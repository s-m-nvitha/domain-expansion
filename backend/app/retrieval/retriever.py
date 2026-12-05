"""
Context-aware retrieval engine with structured intent parsing, optional embedding signal,
bitemporal filtering, provenance citations, and 'Why not?' exclusion explanations.
"""

from __future__ import annotations

import re
from typing import Any, Optional

import numpy as np

from app.config import settings
from app.normalization.normalizer import normalize_attribute_name, normalize_context
from app.schemas.models import ClaimStatus, ClaimVersion, Entity, EventRecord, Observation, Relation, Source
from app.temporal.parser import parse_iso_date
from app.temporal.projector import project_knowledge_as_of


_EMBED_MODEL: Any = None
_EMBED_TRIED: bool = False


def _get_embedding_model() -> Any:
    global _EMBED_MODEL, _EMBED_TRIED
    if not settings.enable_embeddings or _EMBED_TRIED:
        return _EMBED_MODEL
    _EMBED_TRIED = True
    try:
        from sentence_transformers import SentenceTransformer
        _EMBED_MODEL = SentenceTransformer(settings.embedding_model)
    except Exception:
        _EMBED_MODEL = None
    return _EMBED_MODEL


def _cosine_sim(a: np.ndarray, b: np.ndarray) -> float:
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom == 0.0:
        return 0.0
    return float(np.dot(a, b) / denom)


def _lexical_score(query: str, text: str) -> float:
    qt = set(re.findall(r"[a-z0-9]+", query.lower()))
    tt = set(re.findall(r"[a-z0-9]+", text.lower()))
    if not qt or not tt:
        return 0.0
    return round(len(qt & tt) / max(len(qt), 1), 2)


def _contains_phrase(text: str, phrase: str) -> bool:
    """Match a keyword or multi-word phrase on word boundaries."""
    return re.search(rf"\b{re.escape(phrase.strip())}\b", text) is not None


def parse_query_intent(
    query: str,
    entities: list[Entity],
    known_attributes: list[str],
    explicit_context: Optional[str] = None,
    explicit_valid_at: Optional[str] = None,
) -> dict[str, Any]:
    low = query.lower()

    matched_entity: Optional[Entity] = None
    for e in entities:
        if e.name.lower() in low or any(a.lower() in low for a in e.aliases):
            matched_entity = e
            break

    matched_attr: Optional[str] = None
    attr_keywords = {
        "python": "runtime_version",
        "runtime": "runtime_version",
        "version": "runtime_version",
        "live": "residence",
        "residence": "residence",
        "address": "residence",
        "city": "residence",
        "launch": "launch_date",
        "ship": "launch_date",
        "deadline": "deadline",
        "budget": "budget",
        "meeting": "meeting_time",
        "frontend": "frontend_stack",
        "react": "frontend_stack",
        "backend": "backend_framework",
        "fastapi": "backend_framework",
        "coffee": "habit",
        "like": "preference",
        "diet": "diet",
        "demo": "demo_date",
    }
    for kw, attr in attr_keywords.items():
        if kw in low:
            matched_attr = attr
            break
    if not matched_attr:
        for attr in known_attributes:
            if attr.replace("_", " ") in low or attr in low:
                matched_attr = attr
                break

    ctx = normalize_context(explicit_context) if explicit_context else None
    if not ctx:
        for candidate_ctx in ["legacy_service", "legacy", "new_backend", "work", "mentoring", "personal"]:
            if _contains_phrase(low, candidate_ctx.replace("_", " ")) or _contains_phrase(low, candidate_ctx):
                ctx = "legacy_service" if candidate_ctx == "legacy" else candidate_ctx
                break

    intent_type = "current"
    if re.search(r"\b(conflict\w*|disput\w*|contradict\w*)\b", low):
        intent_type = "conflicts"
    elif explicit_valid_at or re.search(r"\b(history|historical|before|used to|was|previous|previously|on)\b", low):
        intent_type = "historical"
    elif re.search(r"\b(change\w*|diff|evolv\w*)\b", low):
        intent_type = "changes"
    elif re.search(r"\b(why|explain\w*|decision\w*)\b", low):
        intent_type = "explanations"

    return {
        "entity": matched_entity.name if matched_entity else None,
        "entity_id": matched_entity.id if matched_entity else None,
        "attribute": normalize_attribute_name(matched_attr) if matched_attr else None,
        "context": ctx,
        "valid_at": explicit_valid_at,
        "intent_type": intent_type,
    }


def retrieve_memories(
    query: str,
    claims: list[ClaimVersion],
    entities: list[Entity],
    events: list[EventRecord],
    sources: dict[str, Source],
    observations: dict[str, Observation],
    relations: list[Relation],
    valid_at: Optional[str] = None,
    known_at: Optional[str] = None,
    context: Optional[str] = None,
    include_quarantined: bool = False,
) -> dict[str, Any]:
    known_attrs = sorted({c.attribute for c in claims})
    intent = parse_query_intent(query, entities, known_attrs, explicit_context=context, explicit_valid_at=valid_at)

    projected = project_knowledge_as_of(claims, events, known_at=known_at)
    target_date = parse_iso_date(valid_at)

    ref_date = parse_iso_date(known_at)
    if ref_date is None:
        candidate_dates = [
            d
            for p in projected.values()
            for d in (
                parse_iso_date(p.get("valid_from")),
                parse_iso_date(p["claim"].recorded_at[:10]),
            )
            if d is not None
        ]
        ref_date = max(candidate_dates) if candidate_dates else None

    embed_model = _get_embedding_model()
    q_vec = embed_model.encode(query) if embed_model is not None else None

    grouped: dict[str, list[dict[str, Any]]] = {
        "current": [],
        "historical": [],
        "disputed": [],
        "quarantined": [],
    }
    why_not: list[dict[str, Any]] = []

    rel_count_by_claim: dict[str, int] = {}
    for r in relations:
        rel_count_by_claim[r.source_claim_id] = rel_count_by_claim.get(r.source_claim_id, 0) + 1
        rel_count_by_claim[r.target_claim_id] = rel_count_by_claim.get(r.target_claim_id, 0) + 1

    for c in claims:
        proj_entry = projected.get(c.id)
        if proj_entry is None:
            why_not.append({
                "claim_id": c.id,
                "entity_name": c.entity_name,
                "attribute": c.attribute,
                "value": c.value,
                "reason_code": "NOT_YET_RECORDED",
                "explanation": f"Recorded on {c.recorded_at[:10]}, after requested known_at={known_at}.",
            })
            continue

        eff_status = proj_entry["status"]
        eff_from = proj_entry["valid_from"]
        eff_to = proj_entry["valid_to"]

        text_blob = f"{c.entity_name} {c.attribute} {c.value} {c.context} {c.evidence_span}"
        lex = _lexical_score(query, text_blob)
        sem_score = lex
        if q_vec is not None and embed_model is not None:
            c_vec = embed_model.encode(text_blob)
            sem_score = round((_cosine_sim(q_vec, c_vec) + 1.0) / 2.0, 2)

        ent_match = intent["entity_id"] is None or c.entity_id == intent["entity_id"]
        attr_match = intent["attribute"] is None or c.attribute == intent["attribute"]

        # Skip totally unrelated claims from cluttering why_not unless same entity/attr or lexical overlap
        if not (ent_match and attr_match) and lex < 0.2:
            continue

        if intent["entity_id"] and c.entity_id != intent["entity_id"] and lex < 0.35:
            why_not.append({
                "claim_id": c.id,
                "entity_name": c.entity_name,
                "attribute": c.attribute,
                "value": c.value,
                "reason_code": "DIFFERENT_ENTITY",
                "explanation": f"Belongs to entity '{c.entity_name}', not '{intent['entity']}'.",
            })
            continue

        if intent["attribute"] and c.attribute != intent["attribute"]:
            why_not.append({
                "claim_id": c.id,
                "entity_name": c.entity_name,
                "attribute": c.attribute,
                "value": c.value,
                "reason_code": "DIFFERENT_ATTRIBUTE",
                "explanation": f"Attribute '{c.attribute}' differs from requested '{intent['attribute']}'.",
            })
            continue

        if intent["context"] and c.context != intent["context"]:
            why_not.append({
                "claim_id": c.id,
                "entity_name": c.entity_name,
                "attribute": c.attribute,
                "value": c.value,
                "reason_code": "DIFFERENT_CONTEXT",
                "explanation": f"Context is '{c.context}', excluded by requested context '{intent['context']}'.",
            })
            continue

        if eff_status == ClaimStatus.QUARANTINED.value:
            item = _format_hit(c, eff_status, eff_from, eff_to, sem_score, sources, observations, rel_count_by_claim)
            if include_quarantined:
                grouped["quarantined"].append(item)
            why_not.append({
                "claim_id": c.id,
                "entity_name": c.entity_name,
                "attribute": c.attribute,
                "value": c.value,
                "reason_code": "QUARANTINED",
                "explanation": "Quarantined due to untrusted source or insufficient evidence; never returned as established fact.",
            })
            continue

        if target_date is not None:
            vf = parse_iso_date(eff_from)
            vt = parse_iso_date(eff_to)
            if (vf and target_date < vf) or (vt and target_date > vt):
                why_not.append({
                    "claim_id": c.id,
                    "entity_name": c.entity_name,
                    "attribute": c.attribute,
                    "value": c.value,
                    "reason_code": "OUTSIDE_VALID_TIME",
                    "explanation": f"Valid [{eff_from or '?'} .. {eff_to or 'open'}], outside requested valid_at={target_date.isoformat()}.",
                })
                continue

        item = _format_hit(c, eff_status, eff_from, eff_to, sem_score, sources, observations, rel_count_by_claim)

        eff_to_date = parse_iso_date(eff_to)
        closed_in_past = (
            target_date is None
            and eff_to_date is not None
            and ref_date is not None
            and eff_to_date < ref_date
        )

        if eff_status == ClaimStatus.DISPUTED.value:
            grouped["disputed"].append(item)
        elif eff_status == ClaimStatus.SUPERSEDED.value or proj_entry.get("corrected") or closed_in_past:
            grouped["historical"].append(item)
            if intent["intent_type"] == "current" and not target_date:
                why_not.append({
                    "claim_id": c.id,
                    "entity_name": c.entity_name,
                    "attribute": c.attribute,
                    "value": c.value,
                    "reason_code": "CLOSED_VALID_TIME" if closed_in_past else "SUPERSEDED_OR_CORRECTED",
                    "explanation": f"Closed at valid_to={eff_to or 'corrected'} and moved to historical record.",
                })
        else:
            grouped["current"].append(item)

    for key in grouped:
        grouped[key].sort(key=lambda x: (x["rank_score"]), reverse=True)

    has_any = any(grouped[k] for k in ["current", "disputed", "historical"])
    return {
        "query": query,
        "intent": intent,
        "embeddings_active": embed_model is not None,
        "unknown": not has_any,
        "grouped": grouped,
        "why_not": why_not[:12],
    }


def _format_hit(
    c: ClaimVersion,
    eff_status: str,
    eff_from: Optional[str],
    eff_to: Optional[str],
    sem_score: float,
    sources: dict[str, Source],
    observations: dict[str, Observation],
    rel_count_by_claim: dict[str, int],
) -> dict[str, Any]:
    src = sources.get(c.source_id)
    obs = observations.get(c.observation_id)
    status_boost = 0.35 if eff_status == ClaimStatus.CURRENT.value else (0.25 if eff_status == ClaimStatus.DISPUTED.value else 0.1)
    graph_prox = min(rel_count_by_claim.get(c.id, 0) * 0.05, 0.15)
    rank_score = round(sem_score * 0.35 + c.confidence_score * 0.25 + status_boost + graph_prox, 2)

    return {
        "claim_id": c.id,
        "entity_id": c.entity_id,
        "entity_name": c.entity_name,
        "attribute": c.attribute,
        "value": c.value,
        "context": c.context,
        "status": eff_status,
        "valid_from": eff_from,
        "valid_to": eff_to,
        "recorded_at": c.recorded_at,
        "confidence_label": c.confidence_label.value,
        "confidence_score": c.confidence_score,
        "rank_score": rank_score,
        "semantic_signal": sem_score,
        "provenance": {
            "source_id": c.source_id,
            "source_name": src.name if src else c.source_id,
            "trust_tier": src.trust_tier.value if src else "UNKNOWN",
            "observation_id": c.observation_id,
            "evidence_span": c.evidence_span,
            "raw_text": obs.raw_text if obs else c.evidence_span,
        },
    }
