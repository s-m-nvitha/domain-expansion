"""Bitemporal state projection: valid-time + recorded-time queries and event replay."""

from __future__ import annotations

from collections import defaultdict
from datetime import date
from typing import Any, Optional

from app.schemas.models import ClaimStatus, ClaimVersion, EventRecord, EventType
from app.temporal.parser import parse_iso_date


def _ts_leq(ts_a: str, ts_b: str) -> bool:
    """Compare ISO date/datetime strings by date or timestamp."""
    if len(ts_b) == 10:
        return ts_a[:10] <= ts_b
    return ts_a[:19] <= ts_b[:19]


def project_knowledge_as_of(
    claims: list[ClaimVersion],
    events: list[EventRecord],
    known_at: Optional[str] = None,
) -> dict[str, dict[str, Any]]:
    """
    Reconstruct per-claim status and validity boundaries as the system knew them at `known_at`
    by replaying append-only events up to `known_at`.
    """
    claim_state: dict[str, dict[str, Any]] = {}
    for c in claims:
        if known_at and not _ts_leq(c.recorded_at, known_at):
            continue
        claim_state[c.id] = {
            "claim": c,
            "status": ClaimStatus.CURRENT.value if c.status != ClaimStatus.QUARANTINED else ClaimStatus.QUARANTINED.value,
            "valid_from": c.valid_from,
            "valid_to": c.valid_to,
            "recorded_at": c.recorded_at,
        }

    for ev in events:
        if known_at and not _ts_leq(ev.recorded_at, known_at):
            continue
        payload = ev.payload or {}
        if ev.event_type == EventType.CLAIM_ADDED:
            cid = payload.get("claim_id")
            if cid in claim_state:
                claim_state[cid]["status"] = payload.get("initial_status", ClaimStatus.CURRENT.value)
        elif ev.event_type == EventType.CLAIM_REPLACED:
            old_id = payload.get("replaced_claim_id")
            if old_id in claim_state:
                claim_state[old_id]["status"] = ClaimStatus.SUPERSEDED.value
                if "closed_valid_to" in payload and payload["closed_valid_to"]:
                    claim_state[old_id]["valid_to"] = payload["closed_valid_to"]
        elif ev.event_type == EventType.CLAIM_CORRECTED:
            old_id = payload.get("corrected_claim_id")
            if old_id in claim_state:
                claim_state[old_id]["status"] = ClaimStatus.SUPERSEDED.value
                claim_state[old_id]["corrected"] = True
        elif ev.event_type == EventType.CLAIM_REFINED:
            old_id = payload.get("refined_claim_id")
            if old_id in claim_state:
                claim_state[old_id]["status"] = ClaimStatus.SUPERSEDED.value
                if "closed_valid_to" in payload and payload["closed_valid_to"]:
                    claim_state[old_id]["valid_to"] = payload["closed_valid_to"]
        elif ev.event_type == EventType.CLAIM_QUARANTINED:
            cid = payload.get("claim_id")
            if cid in claim_state:
                claim_state[cid]["status"] = ClaimStatus.QUARANTINED.value
        elif ev.event_type == EventType.CONFLICT_RECORDED:
            for cid in ev.affected_claim_ids:
                if cid in claim_state:
                    claim_state[cid]["status"] = ClaimStatus.DISPUTED.value
        elif ev.event_type == EventType.DEPENDENCY_FLAGGED:
            dep_id = payload.get("dependent_claim_id")
            if dep_id in claim_state and claim_state[dep_id]["status"] == ClaimStatus.CURRENT.value:
                claim_state[dep_id]["status"] = ClaimStatus.WARNING.value
        elif ev.event_type == EventType.REVIEW_RESOLVED:
            for cid, new_status in (payload.get("status_updates") or {}).items():
                if cid in claim_state:
                    claim_state[cid]["status"] = new_status
            for cid, new_to in (payload.get("valid_to_updates") or {}).items():
                if cid in claim_state:
                    claim_state[cid]["valid_to"] = new_to

    return claim_state


def _is_valid_at(valid_from: Optional[str], valid_to: Optional[str], valid_at: date) -> bool:
    vf = parse_iso_date(valid_from)
    vt = parse_iso_date(valid_to)
    if vf and valid_at < vf:
        return False
    if vt and valid_at > vt:
        return False
    return True


def project_bitemporal_view(
    claims: list[ClaimVersion],
    events: list[EventRecord],
    valid_at: Optional[str] = None,
    known_at: Optional[str] = None,
) -> dict[str, Any]:
    """
    Answer bitemporal queries:
    1. What was true at `valid_at` using what was known at `known_at`?
    2. What changed and what hindsight exists today vs `known_at`?
    """
    target_valid = parse_iso_date(valid_at) or date(2026, 12, 3)
    state_then = project_knowledge_as_of(claims, events, known_at=known_at)
    state_now = project_knowledge_as_of(claims, events, known_at=None)

    active_at_point: list[dict[str, Any]] = []
    slots: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)

    for cid, entry in state_then.items():
        claim: ClaimVersion = entry["claim"]
        status = entry["status"]
        if status == ClaimStatus.QUARANTINED.value:
            continue
        if entry.get("corrected"):
            # Corrected erroneous facts are preserved in history but not valid truth
            continue
        if _is_valid_at(entry["valid_from"], entry["valid_to"], target_valid):
            item = {
                "claim_id": claim.id,
                "entity_id": claim.entity_id,
                "entity_name": claim.entity_name,
                "attribute": claim.attribute,
                "value": claim.value,
                "context": claim.context,
                "status": status,
                "valid_from": entry["valid_from"],
                "valid_to": entry["valid_to"],
                "recorded_at": claim.recorded_at,
                "evidence_span": claim.evidence_span,
                "source_id": claim.source_id,
                "valid_time_uncertain": claim.valid_time_uncertain,
            }
            active_at_point.append(item)
            slots[(claim.entity_name, claim.attribute)].append(item)

    # Compute structured slot answers and hindsight notes
    slot_answers: list[dict[str, Any]] = []
    for (ent_name, attr), items in sorted(slots.items()):
        statuses = {i["status"] for i in items}
        contexts = {i["context"] for i in items}
        if "disputed" in statuses and len(items) > 1:
            summary_state = "disputed"
        elif len(contexts) > 1:
            summary_state = "context_split"
        else:
            summary_state = "resolved"
        slot_answers.append({
            "entity_name": ent_name,
            "attribute": attr,
            "summary_state": summary_state,
            "claims": items,
        })

    # Hindsight: facts known now that were valid at target_valid or changed later, not known at `known_at`
    hindsight: list[dict[str, Any]] = []
    if known_at:
        for cid, entry_now in state_now.items():
            if cid not in state_then:
                c: ClaimVersion = entry_now["claim"]
                if entry_now["status"] != ClaimStatus.QUARANTINED.value:
                    hindsight.append({
                        "claim_id": c.id,
                        "entity_name": c.entity_name,
                        "attribute": c.attribute,
                        "value": c.value,
                        "valid_from": entry_now["valid_from"],
                        "recorded_at": c.recorded_at,
                        "note": f"Recorded later on {c.recorded_at[:10]}: {c.entity_name} {c.attribute} -> {c.value}",
                    })

    # Swimlanes across all non-quarantined claims for SVG timeline
    priority_lanes = {
        "Asha Rao::residence": 0,
        "Project Kestrel::launch_date": 1,
        "Project Kestrel::budget": 2,
        "Asha Rao::meeting_time": 3,
        "Backend Projects::runtime_version": 4,
    }
    lanes: dict[str, dict[str, Any]] = {}
    for c in claims:
        if c.status == ClaimStatus.QUARANTINED:
            continue
        lane_key = f"{c.entity_name}::{c.attribute}"
        if lane_key not in lanes:
            lanes[lane_key] = {
                "lane_id": lane_key,
                "entity_id": c.entity_id,
                "entity_name": c.entity_name,
                "attribute": c.attribute,
                "segments": [],
            }
        known_then = c.id in state_then
        entry = state_then.get(c.id) or state_now.get(c.id)
        lanes[lane_key]["segments"].append({
            "claim_id": c.id,
            "version": c.version,
            "value": c.value,
            "context": c.context,
            "status_then": entry["status"] if entry else c.status.value,
            "status_now": state_now[c.id]["status"] if c.id in state_now else c.status.value,
            "valid_from": (entry["valid_from"] if entry else c.valid_from) or c.recorded_at[:10],
            "valid_to": entry["valid_to"] if entry else c.valid_to,
            "recorded_at": c.recorded_at,
            "known_at_selected_time": known_then,
            "valid_time_uncertain": c.valid_time_uncertain,
            "corrected": bool(entry.get("corrected")) if entry else False,
            "evidence_span": c.evidence_span,
            "source_id": c.source_id,
        })

    ordered_lanes = sorted(
        lanes.values(),
        key=lambda l: (priority_lanes.get(l["lane_id"], 50), l["entity_name"], l["attribute"]),
    )

    # Relevant decision events for timeline markers (include all recorded events so Two Clocks & markers can distinguish known_then)
    timeline_events = [
        {
            "id": ev.id,
            "event_type": ev.event_type.value,
            "recorded_at": ev.recorded_at,
            "affected_claim_ids": ev.affected_claim_ids,
            "decision_id": ev.decision_id,
            "payload": ev.payload,
            "known_then": (not known_at) or _ts_leq(ev.recorded_at, known_at),
        }
        for ev in events
    ]

    return {
        "valid_at": target_valid.isoformat(),
        "known_at": known_at,
        "slot_answers": slot_answers,
        "active_claims": active_at_point,
        "hindsight": hindsight,
        "lanes": ordered_lanes,
        "events": timeline_events,
    }


def diff_between_times(
    claims: list[ClaimVersion],
    events: list[EventRecord],
    from_known_at: str,
    to_known_at: str,
) -> dict[str, Any]:
    """Show what changed in the memory store between two recorded timestamps."""
    before = project_knowledge_as_of(claims, events, known_at=from_known_at)
    after = project_knowledge_as_of(claims, events, known_at=to_known_at)
    added = []
    status_changes = []
    for cid, entry in after.items():
        c: ClaimVersion = entry["claim"]
        if cid not in before:
            added.append({"claim_id": cid, "entity_name": c.entity_name, "attribute": c.attribute, "value": c.value, "status": entry["status"]})
        else:
            prev_status = before[cid]["status"]
            if prev_status != entry["status"] or before[cid]["valid_to"] != entry["valid_to"]:
                status_changes.append({
                    "claim_id": cid,
                    "entity_name": c.entity_name,
                    "attribute": c.attribute,
                    "value": c.value,
                    "from_status": prev_status,
                    "to_status": entry["status"],
                    "from_valid_to": before[cid]["valid_to"],
                    "to_valid_to": entry["valid_to"],
                })
    return {
        "from_known_at": from_known_at,
        "to_known_at": to_known_at,
        "added": added,
        "status_changes": status_changes,
    }
