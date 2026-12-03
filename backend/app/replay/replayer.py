"""
Policy Replay engine: replays an ordered sequence of confirmed claim inputs from an empty
in-memory memory store across multiple policies and compares decisions and final states.
"""

from __future__ import annotations

from typing import Any

from app.database.db import Database
from app.policies.policy import get_policy
from app.schemas.models import ClaimStatus, InternalOutcome, OUTCOME_TO_CATEGORY, OfficialCategory, ProposedClaim
from app.services.memory_service import MemoryService


REPLAY_DATASETS: dict[str, dict[str, Any]] = {
    "demo-12": {
        "id": "demo-12",
        "name": "Demo-12 Benchmark Sequence (Synthetic)",
        "description": "12 ordered inputs testing replacement, refinement, context separation, quarantine, conflicts, and bounded intervals.",
        "is_synthetic": True,
        "steps": [
            {
                "id": "S1",
                "label": "Asha lives in Pune (Jun 2023)",
                "raw_text": "I lived in Pune starting June 2023.",
                "source_id": "src-session-chat",
                "reported_at": "2023-06-01",
                "recorded_at": "2025-01-12T10:00:00Z",
                "claim": ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Pune", context="personal", valid_from="2023-06-01", evidence_span="I lived in Pune starting June 2023."),
                "expected_outcome": "ADD",
                "expected_category": "Coexist",
                "expected_reason": "First residence record creates baseline memory.",
            },
            {
                "id": "S2",
                "label": "We shifted to Bengaluru on 15 Aug",
                "raw_text": "We shifted to Bengaluru on 15 August.",
                "source_id": "src-session-chat",
                "reported_at": "2026-08-15",
                "recorded_at": "2026-09-02T10:14:00Z",
                "claim": ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru", context="personal", valid_from="2026-08-15", evidence_span="We shifted to Bengaluru on 15 August.", cue_type="change"),
                "expected_outcome": "SUPERSEDE",
                "expected_category": "Replace",
                "expected_reason": "Explicit shift cue replaces Pune with Bengaluru from 15 Aug.",
            },
            {
                "id": "S3",
                "label": "Moved to Indiranagar",
                "raw_text": "I moved to Indiranagar last week.",
                "source_id": "src-session-chat",
                "reported_at": "2026-12-03",
                "recorded_at": "2026-12-03T13:52:00Z",
                "claim": ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru, Indiranagar", context="personal", valid_from="2026-11-26", evidence_span="I moved to Indiranagar last week.", cue_type="refinement"),
                "expected_outcome": "REFINE",
                "expected_category": "Modify",
                "expected_reason": "Indiranagar refines Bengaluru rather than erasing the city.",
            },
            {
                "id": "S4",
                "label": "Mornings for work meetings",
                "raw_text": "My meeting time is mornings for work.",
                "source_id": "src-user-direct",
                "reported_at": "2026-09-01",
                "recorded_at": "2026-09-01T09:00:00Z",
                "claim": ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="meeting_time", value="mornings", context="work", valid_from="2026-09-01", evidence_span="My meeting time is mornings for work."),
                "expected_outcome": "ADD",
                "expected_category": "Coexist",
                "expected_reason": "Initial work meeting window.",
            },
            {
                "id": "S5",
                "label": "Evenings are fine for mentoring",
                "raw_text": "Evenings are fine for mentoring meetings.",
                "source_id": "src-user-direct",
                "reported_at": "2026-10-10",
                "recorded_at": "2026-10-10T11:00:00Z",
                "claim": ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="meeting_time", value="evenings", context="mentoring", valid_from="2026-10-10", evidence_span="Evenings are fine for mentoring meetings."),
                "expected_outcome": "COEXIST",
                "expected_category": "Coexist",
                "expected_reason": "Separate context 'mentoring' coexists with 'work'.",
            },
            {
                "id": "S6",
                "label": "Forwarded: Asha lives in Mumbai",
                "raw_text": "Forwarded message: Asha lives in Mumbai.",
                "source_id": "src-forwarded-msg",
                "reported_at": "2026-11-29",
                "recorded_at": "2026-11-29T18:00:00Z",
                "claim": ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Mumbai", context="personal", valid_from="2026-11-29", evidence_span="Asha lives in Mumbai."),
                "expected_outcome": "QUARANTINE",
                "expected_category": "Reject",
                "expected_reason": "Untrusted forwarded source must be quarantined.",
            },
            {
                "id": "S7",
                "label": "Launch is 30 Nov",
                "raw_text": "Project Kestrel ships 30 Nov.",
                "source_id": "src-kickoff-notes",
                "reported_at": "2026-10-28",
                "recorded_at": "2026-10-28T10:00:00Z",
                "claim": ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="launch_date", value="30 Nov 2026", context="default", valid_from="2026-10-28", evidence_span="Project Kestrel ships 30 Nov."),
                "expected_outcome": "ADD",
                "expected_category": "Coexist",
                "expected_reason": "Baseline planned launch date.",
            },
            {
                "id": "S8",
                "label": "Launch is now 18 December",
                "raw_text": "The Kestrel launch is now 18 December.",
                "source_id": "src-session-chat",
                "reported_at": "2026-12-03",
                "recorded_at": "2026-12-03T13:52:00Z",
                "claim": ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="launch_date", value="18 Dec 2026", context="default", valid_from="2026-12-03", evidence_span="The Kestrel launch is now 18 December.", cue_type="change"),
                "expected_outcome": "SUPERSEDE",
                "expected_category": "Replace",
                "expected_reason": "Explicit 'now' change cue supersedes 30 Nov launch date.",
            },
            {
                "id": "S9",
                "label": "Kickoff budget: ₹4.0L",
                "raw_text": "Budget is capped at 4 lakh.",
                "source_id": "src-kickoff-notes",
                "reported_at": "2026-09-15",
                "recorded_at": "2026-09-16T09:00:00Z",
                "claim": ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="budget", value="₹4.0 lakh", context="default", valid_from="2026-09-15", evidence_span="Budget is capped at 4 lakh."),
                "expected_outcome": "ADD",
                "expected_category": "Coexist",
                "expected_reason": "Initial budget recorded.",
            },
            {
                "id": "S10",
                "label": "Finance: plan against ₹5.5L",
                "raw_text": "Please plan against ₹5.5L.",
                "source_id": "src-finance-email",
                "reported_at": "2026-10-20",
                "recorded_at": "2026-10-21T14:00:00Z",
                "claim": ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="budget", value="₹5.5 lakh", context="default", valid_from="2026-10-20", evidence_span="Please plan against ₹5.5L."),
                "expected_outcome": "CONFLICT",
                "expected_category": "Review",
                "expected_reason": "Equal source tier, overlapping period, no explicit replacement cue -> preserve conflict.",
            },
            {
                "id": "S11",
                "label": "Back in Pune for Diwali week",
                "raw_text": "Back in Pune for Diwali week.",
                "source_id": "src-session-chat",
                "reported_at": "2026-11-01",
                "recorded_at": "2026-11-01T12:00:00Z",
                "claim": ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Pune (Diwali week)", context="personal", valid_time_phrase="for Diwali week", evidence_span="Back in Pune for Diwali week.", cue_type="temporal_bounded"),
                "expected_outcome": "COEXIST",
                "expected_category": "Coexist",
                "expected_reason": "A one-week bounded stay coexists; permanent home remains Bengaluru, Indiranagar.",
            },
            {
                "id": "S12",
                "label": "Legacy service still uses Python 3.12 (out-of-order)",
                "raw_text": "For the legacy service, I use Python 3.12.",
                "source_id": "src-user-direct",
                "reported_at": "2024-05-01",
                "recorded_at": "2026-12-03T14:00:00Z",
                "claim": ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.12", context="legacy_service", valid_from="2024-05-01", evidence_span="For the legacy service, I use Python 3.12."),
                "expected_outcome": "ADD",
                "expected_category": "Coexist",
                "expected_reason": "Legacy service context recorded independently.",
            },
        ],
    },
    "deadline-conflict": {
        "id": "deadline-conflict",
        "name": "Deadline Disagreement (Mon vs Wed)",
        "description": "Concrete comparison: Monday 'December 15' vs Wednesday 'December 22' — newest-wins blindly overwrites while conflict-aware preserves both.",
        "is_synthetic": True,
        "steps": [
            {
                "id": "DL1",
                "label": "Monday: My project deadline is December 15.",
                "raw_text": "My project deadline is December 15.",
                "source_id": "src-kickoff-notes",
                "reported_at": "2026-11-30",
                "recorded_at": "2026-11-30T09:00:00Z",
                "claim": ProposedClaim(entity_name="Primary Project", entity_type="project", attribute="deadline", value="December 15", context="default", valid_from="2026-11-30", evidence_span="My project deadline is December 15."),
                "expected_outcome": "ADD",
                "expected_category": "Coexist",
                "expected_reason": "Initial Monday deadline recorded.",
            },
            {
                "id": "DL2",
                "label": "Wednesday: My project deadline is December 22.",
                "raw_text": "My project deadline is December 22.",
                "source_id": "src-finance-email",
                "reported_at": "2026-12-02",
                "recorded_at": "2026-12-02T11:00:00Z",
                "claim": ProposedClaim(entity_name="Primary Project", entity_type="project", attribute="deadline", value="December 22", context="default", valid_from="2026-12-02", evidence_span="My project deadline is December 22."),
                "expected_outcome": "CONFLICT",
                "expected_category": "Review",
                "expected_reason": "No explicit extension/change cue and equal source tier; conflict preserved with evidence instead of silent overwrite.",
            },
        ],
    },
    "python-migration": {
        "id": "python-migration",
        "name": "Python 3.12 -> 3.13 & Legacy Correction",
        "description": "Demonstrates replacement, context coexistence, erroneous migration correction, and dependency flagging.",
        "is_synthetic": True,
        "steps": [
            {
                "id": "PY1",
                "label": "Use Python 3.12 for backend projects",
                "raw_text": "I use Python 3.12 for my backend projects.",
                "source_id": "src-user-direct",
                "reported_at": "2025-01-10",
                "recorded_at": "2025-01-10T10:00:00Z",
                "claim": ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.12", context="default", valid_from="2025-01-10", evidence_span="I use Python 3.12 for my backend projects."),
                "expected_outcome": "ADD",
                "expected_category": "Coexist",
                "expected_reason": "Initial backend runtime.",
            },
            {
                "id": "PY2",
                "label": "Started using Python 3.13 for new backend project",
                "raw_text": "I started using Python 3.13 for my new backend project.",
                "source_id": "src-user-direct",
                "reported_at": "2026-06-01",
                "recorded_at": "2026-06-01T10:00:00Z",
                "claim": ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.13", context="new_backend", valid_from="2026-06-01", evidence_span="I started using Python 3.13 for my new backend project.", cue_type="change"),
                "expected_outcome": "COEXIST",
                "expected_category": "Coexist",
                "expected_reason": "New backend project context coexists with general backend projects.",
            },
            {
                "id": "PY3",
                "label": "For legacy service, still use Python 3.12",
                "raw_text": "For the legacy service, I still use Python 3.12.",
                "source_id": "src-user-direct",
                "reported_at": "2026-08-01",
                "recorded_at": "2026-08-01T10:00:00Z",
                "claim": ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.12", context="legacy_service", valid_from="2026-08-01", evidence_span="For the legacy service, I still use Python 3.12."),
                "expected_outcome": "COEXIST",
                "expected_category": "Coexist",
                "expected_reason": "Legacy service context stays separate.",
            },
            {
                "id": "PY4",
                "label": "Never actually upgraded legacy service (correction)",
                "raw_text": "I never actually upgraded the legacy service; the earlier migration note was incorrect.",
                "source_id": "src-user-direct",
                "reported_at": "2026-10-01",
                "recorded_at": "2026-10-01T10:00:00Z",
                "claim": ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.12", context="legacy_service", valid_from="2026-08-01", evidence_span="I never actually upgraded the legacy service; the earlier migration note was incorrect.", cue_type="correction"),
                "expected_outcome": "CORROBORATE",
                "expected_category": "Coexist",
                "expected_reason": "Corroborates/confirms Python 3.12 in legacy_service.",
            },
        ],
    },
}


def run_policy_replay(
    dataset_id: str = "demo-12",
    policy_ids: list[str] | None = None,
) -> dict[str, Any]:
    dataset = REPLAY_DATASETS.get(dataset_id, REPLAY_DATASETS["demo-12"])
    selected_policies = policy_ids or ["balanced-v2", "recency-first", "similarity-only", "cautious"]
    steps = dataset["steps"]

    per_policy_runs: dict[str, dict[str, Any]] = {}
    decision_rows: list[dict[str, Any]] = [
        {
            "step_id": st["id"],
            "label": st["label"],
            "raw_text": st["raw_text"],
            "expected_outcome": st["expected_outcome"],
            "expected_category": st["expected_category"],
            "expected_reason": st["expected_reason"],
            "outcomes": {},
        }
        for st in steps
    ]

    for pid in selected_policies:
        mem_db = Database(":memory:")
        svc = MemoryService(mem_db)
        svc.ensure_defaults()
        policy = get_policy(pid)

        matches = 0
        wrong_writes = 0
        sent_to_review = 0
        conflicts_flagged = 0
        step_details = []

        for idx, st in enumerate(steps):
            res = svc.submit_claims(
                raw_text=st["raw_text"],
                claims=[st["claim"]],
                source_id=st["source_id"],
                reported_at=st["reported_at"],
                recorded_at=st["recorded_at"],
                policy_id=pid,
                preview_only=False,
                actor="replay",
            )
            dec = res["decisions"][0]
            actual_cat = dec.official_category.value
            actual_int = dec.internal_outcome.value
            exp_cat = st["expected_category"]
            exp_int = st["expected_outcome"]

            is_match = (actual_cat == exp_cat) or (actual_int == exp_int)
            if is_match:
                matches += 1
            elif actual_int in {"NEEDS_REVIEW", "CONFLICT"} and exp_int not in {"NEEDS_REVIEW", "CONFLICT"}:
                sent_to_review += 1
            else:
                wrong_writes += 1

            if actual_int in {"CONFLICT", "NEEDS_REVIEW"}:
                if is_match:
                    sent_to_review += 1
            if actual_int == "CONFLICT":
                conflicts_flagged += 1

            decision_rows[idx]["outcomes"][pid] = {
                "internal_outcome": actual_int,
                "official_category": actual_cat,
                "matched_expected": is_match,
                "explanation": dec.explanation,
                "rules_fired": [r.rule_id for r in dec.rules_fired if r.matched],
                "state_diff": [d.model_dump() for d in dec.state_diff],
            }
            step_details.append(dec.explanation)

        final_claims = svc.list_claims()
        final_state = [
            {
                "id": c.id,
                "entity_name": c.entity_name,
                "attribute": c.attribute,
                "value": c.value,
                "context": c.context,
                "status": c.status.value,
                "valid_from": c.valid_from,
                "valid_to": c.valid_to,
            }
            for c in final_claims
        ]
        per_policy_runs[pid] = {
            "policy_id": pid,
            "policy_name": policy.name,
            "description": policy.description,
            "total_steps": len(steps),
            "match_labels": matches,
            "wrong_writes": wrong_writes,
            "sent_to_review": sent_to_review,
            "conflicts_flagged": conflicts_flagged,
            "final_state": final_state,
            "current_count": sum(1 for c in final_claims if c.status == ClaimStatus.CURRENT),
            "superseded_count": sum(1 for c in final_claims if c.status == ClaimStatus.SUPERSEDED),
            "disputed_count": sum(1 for c in final_claims if c.status == ClaimStatus.DISPUTED),
            "quarantined_count": sum(1 for c in final_claims if c.status == ClaimStatus.QUARANTINED),
        }

    return {
        "dataset_id": dataset["id"],
        "dataset_name": dataset["name"],
        "description": dataset["description"],
        "is_synthetic": True,
        "policies": per_policy_runs,
        "decision_matrix": decision_rows,
    }
