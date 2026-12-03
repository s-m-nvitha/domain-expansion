"""
Pure deterministic decision engine for DOMAIN EXPANSION.

NON-NEGOTIABLE GUARANTEES:
- Pure function: no LLM calls, no embedding model calls, no system clock reads,
  no database I/O, no hidden mutable global state.
- Identical inputs + policy produce identical DecisionEvaluation outputs.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional

from app.normalization.normalizer import (
    is_value_refinement,
    normalize_attribute_name,
    normalize_context,
    resolve_entity_conservative,
    values_equivalent,
)
from app.schemas.models import (
    AttributeSpec,
    CandidateMatch,
    ClaimStatus,
    ClaimVersion,
    ComparisonRow,
    ConfidenceAssessment,
    ConfidenceComponent,
    ConfidenceLevel,
    DatePrecision,
    DependencyLink,
    Entity,
    InternalOutcome,
    OUTCOME_TO_CATEGORY,
    OfficialCategory,
    PolicyConfig,
    ProposedClaim,
    RuleFired,
    Source,
    StateDiffItem,
    TrustTier,
)
from app.temporal.parser import (
    compare_valid_dates,
    intervals_overlap,
    parse_iso_date,
    parse_temporal_phrase,
    prev_day_iso,
)


@dataclass(frozen=True)
class MemoryStateSnapshot:
    entities: tuple[Entity, ...]
    attributes: dict[str, AttributeSpec]
    sources: dict[str, Source]
    claims: tuple[ClaimVersion, ...]
    dependency_links: tuple[DependencyLink, ...]


@dataclass(frozen=True)
class DecisionContext:
    raw_text: str
    source_id: str
    reported_at: str
    recorded_at: str
    human_confirmed: bool = True
    actor: str = "user"


@dataclass
class DecisionEvaluation:
    normalized_claim: ProposedClaim
    resolved_entity: Optional[Entity]
    ambiguous_entities: list[Entity]
    candidates: list[CandidateMatch]
    comparison: list[ComparisonRow]
    rules_fired: list[RuleFired]
    temporal_analysis: dict[str, Any]
    context_analysis: dict[str, Any]
    confidence: ConfidenceAssessment
    internal_outcome: InternalOutcome
    official_category: OfficialCategory
    explanation: str
    state_diff: list[StateDiffItem]
    affected_dependencies: list[str]
    review_requests: list[dict[str, Any]] = field(default_factory=list)
    target_claim_ids: list[str] = field(default_factory=list)
    closed_valid_to: Optional[str] = None
    stages: list[dict[str, Any]] = field(default_factory=list)


def _token_similarity(a: str, b: str) -> float:
    ta = set(re.findall(r"[a-z0-9]+", a.lower()))
    tb = set(re.findall(r"[a-z0-9]+", b.lower()))
    if not ta or not tb:
        return 0.0
    return round(len(ta & tb) / len(ta | tb), 2)


def _detect_cue_in_text(raw_text: str, vocab: list[str]) -> Optional[str]:
    lower = raw_text.lower()
    for cue in vocab:
        if cue.lower() in lower:
            return cue
    return None


def _compute_confidence(
    incoming: ProposedClaim,
    source: Optional[Source],
    human_confirmed: bool,
    corroboration_count: int,
    attr_spec: Optional[AttributeSpec],
    reported_at: str,
    recorded_at: str,
    policy: PolicyConfig,
    grounding_ok: bool,
) -> ConfidenceAssessment:
    components: list[ConfidenceComponent] = []

    # 1. Grounding quality
    if grounding_ok and incoming.evidence_span:
        g_lvl = ConfidenceLevel.HIGH
        g_detail = "exact span verified in source text"
        g_val = 1.0
    elif incoming.evidence_span:
        g_lvl = ConfidenceLevel.LOW
        g_detail = "span mismatch against source text"
        g_val = 0.2
    else:
        g_lvl = ConfidenceLevel.LOW
        g_detail = "missing evidence span"
        g_val = 0.1
    components.append(ConfidenceComponent(name="evidence", level=g_lvl, detail=g_detail, weight=0.25))

    # 2. Source tier
    tier = source.trust_tier if source else TrustTier.LOW
    if tier == TrustTier.HIGH:
        s_lvl, s_val = ConfidenceLevel.HIGH, 1.0
    elif tier == TrustTier.MEDIUM:
        s_lvl, s_val = ConfidenceLevel.MEDIUM, 0.7
    elif tier == TrustTier.LOW:
        s_lvl, s_val = ConfidenceLevel.LOW, 0.4
    else:
        s_lvl, s_val = ConfidenceLevel.LOW, 0.1
    components.append(
        ConfidenceComponent(
            name="source",
            level=s_lvl,
            detail=source.source_type if source else "unknown source",
            weight=0.30,
        )
    )

    # 3. Corroboration
    if corroboration_count >= 1:
        c_lvl, c_val = ConfidenceLevel.HIGH, 1.0
        c_detail = f"{corroboration_count} corroborating claim(s)"
    else:
        c_lvl, c_val = ConfidenceLevel.MEDIUM, 0.55
        c_detail = "single source so far"
    components.append(ConfidenceComponent(name="corroboration", level=c_lvl, detail=c_detail, weight=0.20))

    # 4. Human confirmation
    h_lvl = ConfidenceLevel.HIGH if human_confirmed else ConfidenceLevel.MEDIUM
    h_val = 1.0 if human_confirmed else 0.5
    components.append(
        ConfidenceComponent(
            name="confirmation",
            level=h_lvl,
            detail="human confirmed" if human_confirmed else "automated proposal",
            weight=0.15,
        )
    )

    # 5. Date precision / completeness
    if incoming.valid_time_uncertain or incoming.date_precision == DatePrecision.UNKNOWN:
        d_lvl, d_val = ConfidenceLevel.LOW, 0.35
        d_detail = "uncertain or approximate date"
    elif incoming.date_precision == DatePrecision.MONTH:
        d_lvl, d_val = ConfidenceLevel.MEDIUM, 0.7
        d_detail = "month-level precision"
    else:
        d_lvl, d_val = ConfidenceLevel.HIGH, 1.0
        d_detail = f"{incoming.date_precision.value}-level precision"
    components.append(ConfidenceComponent(name="date precision", level=d_lvl, detail=d_detail, weight=0.10))

    score = round(
        g_val * 0.25 + s_val * 0.30 + c_val * 0.20 + h_val * 0.15 + d_val * 0.10,
        2,
    )

    # Freshness check (flags staleness, never increases confidence)
    stale = False
    staleness_reason = None
    freshness_days = attr_spec.freshness_days if attr_spec and attr_spec.freshness_days else policy.default_freshness_days
    d_rep = parse_iso_date(reported_at)
    d_rec = parse_iso_date(recorded_at)
    if d_rep and d_rec and (d_rec - d_rep).days > freshness_days:
        stale = True
        staleness_reason = f"Observation is {(d_rec - d_rep).days} days old (freshness threshold: {freshness_days}d)."

    if tier == TrustTier.UNTRUSTED or not grounding_ok:
        overall = ConfidenceLevel.LOW
    elif score >= 0.80 and s_lvl != ConfidenceLevel.LOW:
        overall = ConfidenceLevel.HIGH
    elif score >= 0.55:
        overall = ConfidenceLevel.MEDIUM
    else:
        overall = ConfidenceLevel.LOW

    return ConfidenceAssessment(
        overall=overall,
        score=score,
        stale=stale,
        staleness_reason=staleness_reason,
        components=components,
    )


def _find_dependents(claim_ids: list[str], links: tuple[DependencyLink, ...], claims_by_id: dict[str, ClaimVersion]) -> list[str]:
    result: list[str] = []
    seen = set(claim_ids)
    queue = list(claim_ids)
    while queue:
        cid = queue.pop(0)
        for link in links:
            if link.depends_on_claim_id == cid and link.dependent_claim_id not in seen:
                dep = claims_by_id.get(link.dependent_claim_id)
                if dep and dep.status not in {ClaimStatus.SUPERSEDED, ClaimStatus.QUARANTINED}:
                    seen.add(link.dependent_claim_id)
                    result.append(link.dependent_claim_id)
                    queue.append(link.dependent_claim_id)
    return result


def evaluate_claim(
    state: MemoryStateSnapshot,
    incoming: ProposedClaim,
    policy: PolicyConfig,
    ctx: DecisionContext,
) -> DecisionEvaluation:
    """
    Pure deterministic arbitration of a confirmed incoming claim against current memory state.
    """
    rules_fired: list[RuleFired] = []
    review_requests: list[dict[str, Any]] = []

    # --- Normalization & Temporal Parsing ---
    norm_attr = normalize_attribute_name(incoming.attribute)
    norm_ctx = normalize_context(incoming.context)
    attr_spec = state.attributes.get(norm_attr)

    resolved_entity, ambiguous_entities = resolve_entity_conservative(incoming.entity_name, list(state.entities))

    # Parse temporal phrase if valid_from isn't already explicitly set or if phrase provided
    temp_res = parse_temporal_phrase(
        incoming.valid_time_phrase or incoming.valid_from,
        ctx.reported_at,
    )
    eff_valid_from = incoming.valid_from or temp_res.valid_from
    eff_valid_to = incoming.valid_to or temp_res.valid_to
    eff_precision = incoming.date_precision if incoming.valid_from else temp_res.precision
    eff_uncertain = incoming.valid_time_uncertain or temp_res.uncertain

    # Grounding check: evidence span must appear in raw_text (case-insensitive trimmed check)
    span = incoming.evidence_span.strip()
    grounding_ok = bool(span) and (span.lower() in ctx.raw_text.lower())
    if span and grounding_ok and incoming.evidence_start < 0:
        idx = ctx.raw_text.lower().find(span.lower())
        ev_start, ev_end = idx, idx + len(span)
    else:
        ev_start, ev_end = incoming.evidence_start, incoming.evidence_end

    # Detect explicit cues from claim cue_type OR raw text + attribute vocabulary
    corr_vocab = list(policy.correction_cue_vocabulary) + (attr_spec.correction_cues if attr_spec else [])
    chg_vocab = list(policy.change_cue_vocabulary) + (attr_spec.change_cues if attr_spec else [])
    detected_corr_cue = _detect_cue_in_text(ctx.raw_text, corr_vocab)
    detected_chg_cue = _detect_cue_in_text(ctx.raw_text, chg_vocab)

    eff_cue = incoming.cue_type
    if eff_cue == "none":
        if detected_corr_cue:
            eff_cue = "correction"
        elif temp_res.is_bounded:
            eff_cue = "temporal_bounded"
        elif detected_chg_cue:
            eff_cue = "change"

    normalized_claim = incoming.model_copy(
        update={
            "attribute": norm_attr,
            "context": norm_ctx,
            "valid_from": eff_valid_from,
            "valid_to": eff_valid_to,
            "date_precision": eff_precision,
            "valid_time_uncertain": eff_uncertain,
            "evidence_start": ev_start,
            "evidence_end": ev_end,
            "cue_type": eff_cue,
            "validated": grounding_ok,
        }
    )

    source = state.sources.get(ctx.source_id)
    claims_by_id = {c.id: c for c in state.claims}

    # --- Candidate Discovery (structured slot + related claims) ---
    candidates: list[CandidateMatch] = []
    same_entity_attr_claims: list[ClaimVersion] = []
    for c in state.claims:
        if c.status == ClaimStatus.QUARANTINED:
            continue
        ent_match = (resolved_entity and c.entity_id == resolved_entity.id) or (
            c.entity_name.strip().lower() == incoming.entity_name.strip().lower()
        )
        attr_match = c.attribute == norm_attr
        sim = _token_similarity(
            f"{incoming.entity_name} {norm_attr} {incoming.value} {ctx.raw_text}",
            f"{c.entity_name} {c.attribute} {c.value} {c.evidence_span}",
        )
        if ent_match and attr_match:
            same_entity_attr_claims.append(c)
            reason = "same entity + attribute · slot match" if c.status != ClaimStatus.SUPERSEDED else "same slot, already closed"
            candidates.append(
                CandidateMatch(
                    claim_id=c.id,
                    entity_name=c.entity_name,
                    attribute=c.attribute,
                    value=c.value,
                    context=c.context,
                    status=c.status,
                    valid_from=c.valid_from,
                    valid_to=c.valid_to,
                    similarity_score=round(max(sim, 0.85 if c.status == ClaimStatus.CURRENT else 0.65), 2),
                    selection_reason=reason,
                )
            )
        elif ent_match or sim >= 0.25:
            candidates.append(
                CandidateMatch(
                    claim_id=c.id,
                    entity_name=c.entity_name,
                    attribute=c.attribute,
                    value=c.value,
                    context=c.context,
                    status=c.status,
                    valid_from=c.valid_from,
                    valid_to=c.valid_to,
                    similarity_score=sim,
                    selection_reason="same entity, different attribute" if ent_match else "lexical similarity candidate",
                )
            )

    candidates.sort(key=lambda m: m.similarity_score, reverse=True)

    active_slot_claims = [
        c for c in same_entity_attr_claims if c.status in {ClaimStatus.CURRENT, ClaimStatus.DISPUTED, ClaimStatus.WARNING}
    ]
    same_context_active = [c for c in active_slot_claims if c.context == norm_ctx]

    # Build comparison rows against active slot claims
    comparison: list[ComparisonRow] = []
    inc_rank = policy.source_trust_ranks.get(source.trust_tier if source else TrustTier.LOW, 1)
    for c in active_slot_claims:
        c_src = state.sources.get(c.source_id)
        c_rank = policy.source_trust_ranks.get(c_src.trust_tier if c_src else TrustTier.LOW, 1)
        if values_equivalent(c.value, incoming.value):
            val_rel = "identical value"
            both_true = "yes"
        elif is_value_refinement(c.value, incoming.value):
            val_rel = "narrower / refinement"
            both_true = "yes"
        else:
            val_rel = "different value"
            both_true = "yes" if (c.context != norm_ctx or (attr_spec and attr_spec.cardinality.value == "multi")) else "no"

        t_order = compare_valid_dates(eff_valid_from, c.valid_from)
        ctx_rel = "same" if c.context == norm_ctx else f"different ({c.context} vs {norm_ctx})"
        if inc_rank > c_rank:
            s_rank = "incoming higher"
        elif inc_rank < c_rank:
            s_rank = "existing higher"
        else:
            s_rank = "equal"

        comparison.append(
            ComparisonRow(
                candidate_claim_id=c.id,
                value_relation=val_rel,
                both_true_at_once=both_true,
                time_order=t_order,
                context_relation=ctx_rel,
                source_rank=s_rank,
            )
        )

    temporal_analysis = {
        "valid_from": eff_valid_from,
        "valid_to": eff_valid_to,
        "precision": eff_precision.value,
        "uncertain": eff_uncertain,
        "is_bounded": temp_res.is_bounded or bool(eff_valid_to),
        "note": temp_res.note,
    }
    context_analysis = {
        "incoming_context": norm_ctx,
        "existing_contexts": sorted({c.context for c in active_slot_claims}),
        "context_separated": bool(active_slot_claims) and not same_context_active,
    }

    corroboration_hits = sum(1 for c in same_context_active if values_equivalent(c.value, incoming.value))
    confidence = _compute_confidence(
        normalized_claim,
        source,
        ctx.human_confirmed,
        corroboration_hits,
        attr_spec,
        ctx.reported_at,
        ctx.recorded_at,
        policy,
        grounding_ok,
    )

    def _build_stages(outcome: InternalOutcome, category: OfficialCategory) -> list[dict[str, Any]]:
        return [
            {"step": 1, "label": "Input", "detail": f"Source: {source.name if source else ctx.source_id}"},
            {"step": 2, "label": "Extraction", "detail": f"{incoming.entity_name} · {norm_attr} = {incoming.value}"},
            {"step": 3, "label": "Validation", "detail": "Span & entity verified" if grounding_ok and not ambiguous_entities else "Validation flagged"},
            {"step": 4, "label": "Candidates", "detail": f"{len(candidates)} candidate(s) found"},
            {"step": 5, "label": "Comparison", "detail": f"{len(active_slot_claims)} active in slot"},
            {"step": 6, "label": "Temporal", "detail": temp_res.note},
            {"step": 7, "label": "Decision", "detail": f"{outcome.value} ({category.value})"},
            {"step": 8, "label": "Commit", "detail": "Ready to commit" if outcome not in {InternalOutcome.NEEDS_REVIEW, InternalOutcome.CONFLICT} else "Review queued"},
        ]

    # =========================================================================
    # ORDERED RULE SYSTEM
    # =========================================================================

    # RULE 1: Invalid grounding or untrusted source -> QUARANTINE
    if policy.require_grounding_span and not grounding_ok:
        rules_fired.append(RuleFired(rule_id="R-GROUND-01", name="Evidence grounding required", matched=True, summary="Evidence span missing or not found verbatim in source observation."))
        outcome = InternalOutcome.QUARANTINE
        cat = OUTCOME_TO_CATEGORY[outcome]
        review_requests.append({
            "item_type": "missing_evidence",
            "reason": "Claim lacks a verbatim evidence span in the source observation.",
            "question": f"Provide the exact quote supporting '{incoming.entity_name} {norm_attr} = {incoming.value}'.",
            "urgency": "medium",
        })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=ambiguous_entities,
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation="Quarantined: evidence span could not be verified verbatim against the source observation.",
            state_diff=[StateDiffItem(action="quarantine", claim_id="NEW", summary=f"Quarantined ungrounded claim: {incoming.value}")],
            affected_dependencies=[],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    if policy.quarantine_untrusted_sources and source and source.trust_tier == TrustTier.UNTRUSTED:
        rules_fired.append(RuleFired(rule_id="R-TRUST-01", name="Untrusted source quarantine", matched=True, summary=f"Source '{source.name}' is tier UNTRUSTED; quarantined without overwriting established memory."))
        outcome = InternalOutcome.QUARANTINE
        cat = OUTCOME_TO_CATEGORY[outcome]
        review_requests.append({
            "item_type": "quarantined_proposal",
            "reason": f"Claim originated from untrusted source '{source.name}'.",
            "question": f"Confirm with a primary source before accepting '{incoming.entity_name} {norm_attr}: {incoming.value}'.",
            "urgency": "low",
        })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=ambiguous_entities,
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Quarantined: source '{source.name}' has UNTRUSTED tier. Existing memories remain untouched.",
            state_diff=[StateDiffItem(action="quarantine", claim_id="NEW", summary=f"Quarantined proposal from {source.name}")],
            affected_dependencies=[],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    rules_fired.append(RuleFired(rule_id="R-GROUND-01", name="Evidence grounding & trust check", matched=False, summary="Verbatim evidence span verified and source is trusted enough for arbitration."))

    # RULE 1b: Ambiguous entity resolution -> NEEDS_REVIEW
    if ambiguous_entities:
        names = ", ".join(e.name for e in ambiguous_entities)
        rules_fired.append(RuleFired(rule_id="R-ENT-01", name="Conservative entity disambiguation", matched=True, summary=f"Ambiguous entity '{incoming.entity_name}' matches multiple entities: {names}."))
        outcome = InternalOutcome.NEEDS_REVIEW
        cat = OUTCOME_TO_CATEGORY[outcome]
        review_requests.append({
            "item_type": "clarification_question",
            "reason": f"Multiple entities match '{incoming.entity_name}' ({names}).",
            "question": f"Which '{incoming.entity_name}' does this statement refer to: {names}?",
            "urgency": "high",
        })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=None,
            ambiguous_entities=ambiguous_entities,
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Abstained for review: entity name '{incoming.entity_name}' ambiguously matches {names}.",
            state_diff=[StateDiffItem(action="review", claim_id="NEW", summary=f"Clarification queued: which {incoming.entity_name}?")],
            affected_dependencies=[],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    # RULE 1c: Unknown attribute -> NEEDS_REVIEW (unless baseline ignores it)
    if attr_spec is None and policy.flag_unknown_attributes_for_review:
        rules_fired.append(RuleFired(rule_id="R-ATTR-UNK-01", name="Unknown attribute guard", matched=True, summary=f"Attribute '{norm_attr}' is not registered in the attribute vocabulary."))
        outcome = InternalOutcome.NEEDS_REVIEW
        cat = OUTCOME_TO_CATEGORY[outcome]
        review_requests.append({
            "item_type": "unknown_attribute",
            "reason": f"Unknown attribute '{norm_attr}' has no cardinality or cue specification.",
            "question": f"Register '{norm_attr}' as single-value or multi-value before committing?",
            "urgency": "low",
        })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Flagged for review: attribute '{norm_attr}' is not in the configured vocabulary.",
            state_diff=[StateDiffItem(action="review", claim_id="NEW", summary=f"Unknown attribute '{norm_attr}' queued for registration")],
            affected_dependencies=[],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    # RULE 1d: Ambiguous/uncertain date -> NEEDS_REVIEW (when policy flags ambiguous dates)
    if eff_uncertain and policy.flag_ambiguous_dates_for_review and (not eff_valid_from or policy.cautious_mode):
        rules_fired.append(RuleFired(rule_id="R-TIME-UNC-01", name="Uncertain temporal anchor", matched=True, summary=temp_res.note))
        outcome = InternalOutcome.NEEDS_REVIEW
        cat = OUTCOME_TO_CATEGORY[outcome]
        review_requests.append({
            "item_type": "uncertain_date",
            "reason": temp_res.note,
            "question": f"When did '{incoming.entity_name} {norm_attr}: {incoming.value}' take effect?",
            "urgency": "medium",
        })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Abstained for review: temporal expression could not be safely grounded ({temp_res.note}).",
            state_diff=[StateDiffItem(action="review", claim_id="NEW", summary="Uncertain valid-time date queued for review")],
            affected_dependencies=[],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    # =========================================================================
    # BASELINE REPLAY MODES (for Policy Replay comparison only)
    # =========================================================================
    if policy.newest_always_wins_mode and active_slot_claims:
        target = active_slot_claims[-1]
        if values_equivalent(target.value, incoming.value) and target.context == norm_ctx:
            rules_fired.append(RuleFired(rule_id="R-BASE-DUP", name="Newest-wins duplicate", matched=True, summary="Same value as newest claim."))
            outcome = InternalOutcome.CORROBORATE
            cat = OUTCOME_TO_CATEGORY[outcome]
            return DecisionEvaluation(
                normalized_claim=normalized_claim,
                resolved_entity=resolved_entity,
                ambiguous_entities=[],
                candidates=candidates,
                comparison=comparison,
                rules_fired=rules_fired,
                temporal_analysis=temporal_analysis,
                context_analysis=context_analysis,
                confidence=confidence,
                internal_outcome=outcome,
                official_category=cat,
                explanation="Corroborated existing value under recency-first baseline.",
                state_diff=[StateDiffItem(action="corroborate", claim_id=target.id, summary=f"Corroborated {target.id}")],
                affected_dependencies=[],
                target_claim_ids=[target.id],
                stages=_build_stages(outcome, cat),
            )
        rules_fired.append(RuleFired(rule_id="R-BASE-RECENCY", name="Newest always wins", matched=True, summary=f"Blindly replaced {target.id} ({target.value}) ignoring context/cardinality/dates."))
        outcome = InternalOutcome.SUPERSEDE
        cat = OUTCOME_TO_CATEGORY[outcome]
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Recency-first baseline replaced '{target.value}' with newer statement '{incoming.value}'.",
            state_diff=[
                StateDiffItem(action="create", claim_id="NEW", summary=f"Created: {incoming.value}"),
                StateDiffItem(action="supersede", claim_id=target.id, summary=f"Replaced {target.id}: {target.value}"),
            ],
            affected_dependencies=[],
            target_claim_ids=[target.id],
            closed_valid_to=prev_day_iso(eff_valid_from),
            stages=_build_stages(outcome, cat),
        )

    if policy.similarity_overwrite_threshold is not None and candidates:
        top = candidates[0]
        if top.similarity_score >= policy.similarity_overwrite_threshold and not values_equivalent(top.value, incoming.value):
            rules_fired.append(RuleFired(rule_id="R-BASE-SIM", name="Similarity-only overwrite", matched=True, summary=f"Similarity {top.similarity_score} >= {policy.similarity_overwrite_threshold}; overwrote {top.claim_id}."))
            outcome = InternalOutcome.SUPERSEDE
            cat = OUTCOME_TO_CATEGORY[outcome]
            return DecisionEvaluation(
                normalized_claim=normalized_claim,
                resolved_entity=resolved_entity,
                ambiguous_entities=[],
                candidates=candidates,
                comparison=comparison,
                rules_fired=rules_fired,
                temporal_analysis=temporal_analysis,
                context_analysis=context_analysis,
                confidence=confidence,
                internal_outcome=outcome,
                official_category=cat,
                explanation=f"Similarity baseline overwrote {top.claim_id} ({top.value}) based solely on similarity {top.similarity_score}.",
                state_diff=[
                    StateDiffItem(action="create", claim_id="NEW", summary=f"Created: {incoming.value}"),
                    StateDiffItem(action="supersede", claim_id=top.claim_id, summary=f"Overwrote {top.claim_id}"),
                ],
                affected_dependencies=[],
                target_claim_ids=[top.claim_id],
                closed_valid_to=prev_day_iso(eff_valid_from),
                stages=_build_stages(outcome, cat),
            )

    # =========================================================================
    # FULL RULE-BASED ARBITRATION (Rules 2 - 10)
    # =========================================================================

    # RULE 2: Different entity or attribute (no active claims in slot) -> ADD
    if not active_slot_claims:
        rules_fired.append(RuleFired(rule_id="R-ATTR-01", name="Independent slot addition", matched=True, summary=f"No active claims exist for ({incoming.entity_name}, {norm_attr})."))
        outcome = InternalOutcome.ADD
        cat = OUTCOME_TO_CATEGORY[outcome]
        # Check semantic implication warning (e.g. "stopped drinking coffee" -> habit vs preference)
        if attr_spec and attr_spec.implication_warning and incoming.polarity == "negative":
            review_requests.append({
                "item_type": "clarification_question",
                "reason": f"'{norm_attr}' changed ({incoming.value}), which does not automatically imply '{attr_spec.implication_warning}'.",
                "question": incoming.clarification_needed or f"You {incoming.value}. Do you still have the same {attr_spec.implication_warning}?",
                "urgency": "medium",
            })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Added new independent memory for {incoming.entity_name} · {norm_attr} = {incoming.value}.",
            state_diff=[StateDiffItem(action="create", claim_id="NEW", summary=f"Added current claim: {incoming.value}")],
            affected_dependencies=[],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    rules_fired.append(RuleFired(rule_id="R-ATTR-01", name="Slot match found", matched=False, summary=f"Found {len(active_slot_claims)} active claim(s) in slot ({incoming.entity_name}, {norm_attr})."))

    # RULE 3: Clearly different contexts -> COEXIST
    if policy.respect_context_separation and not same_context_active:
        existing_ctxs = ", ".join(sorted({c.context for c in active_slot_claims}))
        rules_fired.append(RuleFired(rule_id="R-CTX-01", name="Context separation", matched=True, summary=f"Incoming context '{norm_ctx}' is distinct from existing context(s): {existing_ctxs}."))
        outcome = InternalOutcome.COEXIST
        cat = OUTCOME_TO_CATEGORY[outcome]
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Coexists in separate context '{norm_ctx}' alongside existing claim(s) in '{existing_ctxs}'.",
            state_diff=[StateDiffItem(action="create", claim_id="NEW", summary=f"Added in context '{norm_ctx}': {incoming.value}")],
            affected_dependencies=[],
            target_claim_ids=[c.id for c in active_slot_claims],
            stages=_build_stages(outcome, cat),
        )

    # Same-context active claims exist from here onward
    # Bounded temporary interval check (e.g. "Back in Pune for Diwali week") -> COEXIST
    if eff_cue == "temporal_bounded" or (eff_valid_to is not None and any(c.valid_to is None for c in same_context_active)):
        if policy.cautious_mode:
            rules_fired.append(RuleFired(rule_id="R-TIME-BND-01", name="Cautious bounded interval", matched=True, summary="Bounded interval alongside open-ended claim; cautious mode requests confirmation."))
            outcome = InternalOutcome.NEEDS_REVIEW
            cat = OUTCOME_TO_CATEGORY[outcome]
            review_requests.append({
                "item_type": "clarification_question",
                "reason": "Temporary bounded interval overlaps with an open-ended claim.",
                "question": f"Is '{incoming.value}' temporary ({eff_valid_from} to {eff_valid_to}) while keeping existing claim active?",
                "urgency": "low",
            })
        else:
            rules_fired.append(RuleFired(rule_id="R-TIME-BND-01", name="Bounded temporary interval", matched=True, summary=f"Bounded interval ({eff_valid_from} to {eff_valid_to}) coexists without closing open-ended memory."))
            outcome = InternalOutcome.COEXIST
            cat = OUTCOME_TO_CATEGORY[outcome]
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Bounded interval ({eff_valid_from} to {eff_valid_to}) preserved alongside open-ended claim.",
            state_diff=[StateDiffItem(action="create" if outcome == InternalOutcome.COEXIST else "review", claim_id="NEW", summary=f"Temporary interval: {incoming.value}")],
            affected_dependencies=[],
            target_claim_ids=[c.id for c in same_context_active],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    # RULE 4: Same claim / value -> CORROBORATE (duplicate handling)
    for target in same_context_active:
        if values_equivalent(target.value, incoming.value) and target.polarity == incoming.polarity:
            rules_fired.append(RuleFired(rule_id="R-DUP-01", name="Duplicate corroboration", matched=True, summary=f"Value '{incoming.value}' matches existing {target.id} in context '{norm_ctx}'."))
            outcome = InternalOutcome.CORROBORATE
            cat = OUTCOME_TO_CATEGORY[outcome]
            return DecisionEvaluation(
                normalized_claim=normalized_claim,
                resolved_entity=resolved_entity,
                ambiguous_entities=[],
                candidates=candidates,
                comparison=comparison,
                rules_fired=rules_fired,
                temporal_analysis=temporal_analysis,
                context_analysis=context_analysis,
                confidence=confidence,
                internal_outcome=outcome,
                official_category=cat,
                explanation=f"Corroborated existing memory {target.id} ('{target.value}') with additional provenance; no duplicate state created.",
                state_diff=[StateDiffItem(action="corroborate", claim_id=target.id, summary=f"Corroborated {target.id} with new evidence")],
                affected_dependencies=[],
                target_claim_ids=[target.id],
                stages=_build_stages(outcome, cat),
            )

    # RULE 5: More specific claim -> REFINE
    if policy.distinguish_refinement:
        for target in same_context_active:
            if eff_cue == "refinement" or is_value_refinement(target.value, incoming.value):
                rules_fired.append(RuleFired(rule_id="R-SPEC-01", name="Specificity refinement", matched=True, summary=f"'{incoming.value}' refines '{target.value}' without contradiction."))
                rules_fired.append(RuleFired(rule_id="R-TIME-01", name="Valid interval preserved", matched=True, summary="Prior version remains valid for earlier interval; new version carries refined value."))
                outcome = InternalOutcome.REFINE
                cat = OUTCOME_TO_CATEGORY[outcome]
                closed_to = prev_day_iso(eff_valid_from) if eff_valid_from else None
                return DecisionEvaluation(
                    normalized_claim=normalized_claim,
                    resolved_entity=resolved_entity,
                    ambiguous_entities=[],
                    candidates=candidates,
                    comparison=comparison,
                    rules_fired=rules_fired,
                    temporal_analysis=temporal_analysis,
                    context_analysis=context_analysis,
                    confidence=confidence,
                    internal_outcome=outcome,
                    official_category=cat,
                    explanation=f"Refined '{target.value}' -> '{incoming.value}' (previous version closed at {closed_to or 'prior boundary'} and preserved in history).",
                    state_diff=[
                        StateDiffItem(action="create", claim_id="NEW", summary=f"Current refined version: {incoming.value}"),
                        StateDiffItem(action="refine", claim_id=target.id, summary=f"Closed {target.id} as previous version"),
                    ],
                    affected_dependencies=[],
                    target_claim_ids=[target.id],
                    closed_valid_to=closed_to,
                    stages=_build_stages(outcome, cat),
                )

    # RULE 6: Multi-value attribute -> COEXIST unless explicit closing/correction cue
    is_multi = attr_spec is not None and attr_spec.cardinality.value == "multi"
    if policy.respect_multi_value_cardinality and is_multi and eff_cue not in {"change", "correction"}:
        rules_fired.append(RuleFired(rule_id="R-CARD-01", name="Multi-value coexistence", matched=True, summary=f"Attribute '{norm_attr}' allows multiple concurrent values; '{incoming.value}' coexists."))
        outcome = InternalOutcome.COEXIST
        cat = OUTCOME_TO_CATEGORY[outcome]
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Coexists: multi-value attribute '{norm_attr}' retains existing value(s) alongside '{incoming.value}'.",
            state_diff=[StateDiffItem(action="create", claim_id="NEW", summary=f"Added multi-value item: {incoming.value}")],
            affected_dependencies=[],
            target_claim_ids=[c.id for c in same_context_active],
            stages=_build_stages(outcome, cat),
        )

    # RULE 7: Explicit correction or change cue
    target = same_context_active[-1]
    if policy.distinguish_correction_vs_change and eff_cue == "correction":
        rules_fired.append(RuleFired(rule_id="R-CUE-CORR-01", name="Explicit correction cue", matched=True, summary=f"Detected correction cue ('{detected_corr_cue or 'explicit'}'): prior record {target.id} was erroneous."))
        affected_deps = _find_dependents([target.id], state.dependency_links, claims_by_id) if policy.flag_dependents_on_change else []
        outcome = InternalOutcome.CORRECT
        cat = OUTCOME_TO_CATEGORY[outcome]
        diff = [
            StateDiffItem(action="create", claim_id="NEW", summary=f"Corrected fact: {incoming.value}"),
            StateDiffItem(action="correct", claim_id=target.id, summary=f"Marked {target.id} ({target.value}) as erroneously recorded"),
        ]
        for dep_id in affected_deps:
            dep_c = claims_by_id[dep_id]
            diff.append(StateDiffItem(action="flag_dependency", claim_id=dep_id, summary=f"Dependent {dep_id} ({dep_c.value}) flagged for review"))
            review_requests.append({
                "item_type": "dependency_warning",
                "reason": f"Claim {dep_id} depended on corrected memory {target.id} ({target.value}).",
                "question": f"Review '{dep_c.entity_name} {dep_c.attribute}: {dep_c.value}' now that {target.id} was corrected to '{incoming.value}'.",
                "affected_claim_ids": [dep_id, target.id],
                "urgency": "high",
            })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Corrected prior record {target.id} ('{target.value}') with '{incoming.value}' via explicit correction cue; historical error preserved.",
            state_diff=diff,
            affected_dependencies=affected_deps,
            target_claim_ids=[target.id],
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    # RULE 8: Valid-time ordering analysis
    time_rel = compare_valid_dates(eff_valid_from, target.valid_from)
    if policy.prevent_out_of_order_overwrite and time_rel == "older":
        rules_fired.append(RuleFired(rule_id="R-TIME-OOO-01", name="Out-of-order protection", matched=True, summary=f"Incoming valid_from ({eff_valid_from}) is older than existing {target.id} ({target.valid_from}). Must not overwrite newer valid fact."))
        outcome = InternalOutcome.COEXIST
        cat = OUTCOME_TO_CATEGORY[outcome]
        # Close incoming claim right before existing valid_from so historical timeline stays consistent
        bounded_end = prev_day_iso(target.valid_from)
        normalized_claim = normalized_claim.model_copy(update={"valid_to": bounded_end})
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis={**temporal_analysis, "valid_to": bounded_end, "out_of_order": True},
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Out-of-order statement recorded as historical interval ({eff_valid_from} to {bounded_end}); newer valid memory {target.id} ({target.value}) remains current.",
            state_diff=[StateDiffItem(action="create", claim_id="NEW", summary=f"Recorded historical claim ({eff_valid_from}..{bounded_end}): {incoming.value}")],
            affected_dependencies=[],
            target_claim_ids=[target.id],
            stages=_build_stages(outcome, cat),
        )

    # Explicit change cue + non-older valid_from -> SUPERSEDE
    if eff_cue == "change" or (eff_cue == "negation" and incoming.polarity != target.polarity):
        rules_fired.append(RuleFired(rule_id="R-CARD-01", name="Single-value slot transition", matched=True, summary=f"Attribute '{norm_attr}' holds one value per context at a time."))
        rules_fired.append(RuleFired(rule_id="R-CUE-CHG-01", name="Explicit change cue", matched=True, summary=f"Detected transition cue ('{detected_chg_cue or eff_cue}') with valid_from {eff_valid_from}."))
        affected_deps = _find_dependents([target.id], state.dependency_links, claims_by_id) if policy.flag_dependents_on_change else []
        outcome = InternalOutcome.SUPERSEDE
        cat = OUTCOME_TO_CATEGORY[outcome]
        closed_to = prev_day_iso(eff_valid_from) if eff_valid_from and eff_valid_from != target.valid_from else eff_valid_from
        diff = [
            StateDiffItem(action="create", claim_id="NEW", summary=f"Current: {incoming.value}"),
            StateDiffItem(action="supersede", claim_id=target.id, summary=f"{target.id} superseded, kept in history"),
        ]
        for dep_id in affected_deps:
            dep_c = claims_by_id[dep_id]
            diff.append(StateDiffItem(action="flag_dependency", claim_id=dep_id, summary=f"{dep_id} ({dep_c.value}) flagged"))
            review_requests.append({
                "item_type": "dependency_warning",
                "reason": f"'{dep_c.entity_name} {dep_c.attribute}: {dep_c.value}' assumed '{target.value}'.",
                "question": f"Update or confirm dependent '{dep_c.value}' after {target.entity_name} {norm_attr} changed to '{incoming.value}'?",
                "affected_claim_ids": [dep_id, target.id],
                "urgency": "high",
            })
        if attr_spec and attr_spec.implication_warning:
            review_requests.append({
                "item_type": "clarification_question",
                "reason": f"'{norm_attr}' changed ({incoming.value}); do not auto-infer '{attr_spec.implication_warning}'.",
                "question": incoming.clarification_needed or f"You changed {norm_attr} to '{incoming.value}'. Does your {attr_spec.implication_warning} remain unchanged?",
                "urgency": "medium",
            })
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Superseded {target.id} ('{target.value}') with '{incoming.value}' based on explicit change cue and temporal order.",
            state_diff=diff,
            affected_dependencies=affected_deps,
            target_claim_ids=[target.id],
            closed_valid_to=closed_to,
            review_requests=review_requests,
            stages=_build_stages(outcome, cat),
        )

    # RULE 9: Source authority & conflict detection for competing single-value claims without change cue
    t_src = state.sources.get(target.source_id)
    t_rank = policy.source_trust_ranks.get(t_src.trust_tier if t_src else TrustTier.LOW, 1)
    if policy.use_source_authority_tiebreak and inc_rank > t_rank and not policy.cautious_mode:
        rules_fired.append(RuleFired(rule_id="R-AUTH-01", name="Source authority precedence", matched=True, summary=f"Incoming source tier ({source.trust_tier.value if source else 'LOW'}) outranks existing ({t_src.trust_tier.value if t_src else 'LOW'})."))
        affected_deps = _find_dependents([target.id], state.dependency_links, claims_by_id) if policy.flag_dependents_on_change else []
        outcome = InternalOutcome.SUPERSEDE
        cat = OUTCOME_TO_CATEGORY[outcome]
        closed_to = prev_day_iso(eff_valid_from)
        diff = [
            StateDiffItem(action="create", claim_id="NEW", summary=f"Authoritative current: {incoming.value}"),
            StateDiffItem(action="supersede", claim_id=target.id, summary=f"Lower-authority {target.id} superseded"),
        ]
        for dep_id in affected_deps:
            diff.append(StateDiffItem(action="flag_dependency", claim_id=dep_id, summary=f"Dependent {dep_id} flagged"))
        return DecisionEvaluation(
            normalized_claim=normalized_claim,
            resolved_entity=resolved_entity,
            ambiguous_entities=[],
            candidates=candidates,
            comparison=comparison,
            rules_fired=rules_fired,
            temporal_analysis=temporal_analysis,
            context_analysis=context_analysis,
            confidence=confidence,
            internal_outcome=outcome,
            official_category=cat,
            explanation=f"Replaced lower-authority claim {target.id} ('{target.value}') with higher-authority source '{incoming.value}'.",
            state_diff=diff,
            affected_dependencies=affected_deps,
            target_claim_ids=[target.id],
            closed_valid_to=closed_to,
            stages=_build_stages(outcome, cat),
        )

    # RULE 10: Conflicting statements in overlapping validity period with no explicit change cue -> CONFLICT
    overlap = intervals_overlap(eff_valid_from, eff_valid_to, target.valid_from, target.valid_to)
    rules_fired.append(RuleFired(rule_id="R-CONF-01", name="Unresolved conflict preservation", matched=True, summary="Same entity/attribute/context, overlapping validity, incompatible values, no replacement cue or source precedence."))
    outcome = InternalOutcome.CONFLICT
    cat = OUTCOME_TO_CATEGORY[outcome]
    review_requests.append({
        "item_type": "conflict",
        "reason": f"Competing values '{target.value}' and '{incoming.value}' overlap in context '{norm_ctx}' with no explicit replacement cue.",
        "question": f"Which value holds for {incoming.entity_name} {norm_attr}: '{target.value}' or '{incoming.value}'?",
        "affected_claim_ids": [target.id],
        "urgency": "high",
    })
    return DecisionEvaluation(
        normalized_claim=normalized_claim,
        resolved_entity=resolved_entity,
        ambiguous_entities=[],
        candidates=candidates,
        comparison=comparison,
        rules_fired=rules_fired,
        temporal_analysis={**temporal_analysis, "intervals_overlap": overlap},
        context_analysis=context_analysis,
        confidence=confidence,
        internal_outcome=outcome,
        official_category=cat,
        explanation=(
            f"Conflict preserved: '{incoming.value}' conflicts with active claim {target.id} ('{target.value}') "
            f"without an explicit change/correction cue or higher source precedence. Both sides preserved for review."
        ),
        state_diff=[
            StateDiffItem(action="flag_conflict", claim_id=target.id, summary=f"Marked {target.id} ({target.value}) disputed"),
            StateDiffItem(action="flag_conflict", claim_id="NEW", summary=f"Recorded competing claim ({incoming.value}) as disputed"),
        ],
        affected_dependencies=[],
        target_claim_ids=[target.id],
        review_requests=review_requests,
        stages=_build_stages(outcome, cat),
    )
