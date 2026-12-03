"""Configurable policy objects for deterministic memory arbitration."""

from __future__ import annotations

from app.schemas.models import PolicyConfig, TrustTier


BUILTIN_POLICIES: dict[str, PolicyConfig] = {
    "balanced-v2": PolicyConfig(
        id="balanced-v2",
        name="Balanced Conflict-Aware v2",
        description=(
            "Full rule-based policy: separates contexts, preserves multi-value attributes, "
            "distinguishes refinements and corrections from temporal replacements, blocks out-of-order "
            "overwrites, quarantines ungrounded/untrusted claims, and flags conflicts & dependencies."
        ),
    ),
    "recency-first": PolicyConfig(
        id="recency-first",
        name="Newest-Wins Baseline",
        description=(
            "Naive baseline policy where newer recorded statements automatically replace existing "
            "claims for the same entity and attribute, ignoring context, cardinality, and out-of-order dates."
        ),
        quarantine_untrusted_sources=False,
        respect_context_separation=False,
        respect_multi_value_cardinality=False,
        distinguish_refinement=False,
        distinguish_correction_vs_change=False,
        prevent_out_of_order_overwrite=False,
        use_source_authority_tiebreak=False,
        flag_ambiguous_dates_for_review=False,
        flag_unknown_attributes_for_review=False,
        flag_dependents_on_change=False,
        newest_always_wins_mode=True,
    ),
    "similarity-only": PolicyConfig(
        id="similarity-only",
        name="Similarity-Only Baseline",
        description=(
            "Baseline that overwrites the most similar existing claim whenever token/text similarity "
            "exceeds threshold, demonstrating why similarity cannot replace semantic conflict rules."
        ),
        quarantine_untrusted_sources=False,
        respect_context_separation=False,
        respect_multi_value_cardinality=False,
        distinguish_refinement=False,
        distinguish_correction_vs_change=False,
        prevent_out_of_order_overwrite=False,
        use_source_authority_tiebreak=False,
        flag_ambiguous_dates_for_review=False,
        flag_unknown_attributes_for_review=False,
        flag_dependents_on_change=False,
        similarity_overwrite_threshold=0.25,
    ),
    "cautious": PolicyConfig(
        id="cautious",
        name="Cautious High-Review Policy",
        description=(
            "Abstains and routes ambiguous temporal bounds, refinements without explicit confirmation, "
            "and cross-source disagreements to human review before altering established facts."
        ),
        cautious_mode=True,
    ),
}


DEFAULT_SOURCES = [
    {
        "id": "src-user-direct",
        "name": "Direct user input",
        "source_type": "direct_statement",
        "trust_tier": TrustTier.HIGH.value,
        "metadata": {"description": "First-party statement entered directly by the owner."},
    },
    {
        "id": "src-session-chat",
        "name": "Developer chat log",
        "source_type": "chat_message",
        "trust_tier": TrustTier.HIGH.value,
        "metadata": {"description": "Authenticated session message with exact character offsets."},
    },
    {
        "id": "src-kickoff-notes",
        "name": "Project kickoff notes",
        "source_type": "meeting_notes",
        "trust_tier": TrustTier.MEDIUM.value,
        "metadata": {"description": "Structured notes captured during planning meetings."},
    },
    {
        "id": "src-finance-email",
        "name": "Finance team email",
        "source_type": "email",
        "trust_tier": TrustTier.MEDIUM.value,
        "metadata": {"description": "Official finance thread with budget guidelines."},
    },
    {
        "id": "src-order-receipt",
        "name": "Verified order receipt",
        "source_type": "receipt",
        "trust_tier": TrustTier.HIGH.value,
        "metadata": {"description": "Corroborating transactional record."},
    },
    {
        "id": "src-forwarded-msg",
        "name": "Forwarded unverified message",
        "source_type": "forwarded",
        "trust_tier": TrustTier.UNTRUSTED.value,
        "metadata": {"description": "Second-hand forwarded snippet without primary provenance."},
    },
    {
        "id": "src-legacy-doc",
        "name": "Legacy wiki page",
        "source_type": "documentation",
        "trust_tier": TrustTier.LOW.value,
        "metadata": {"description": "Older team documentation that may lag behind current code."},
    },
]


def get_policy(policy_id: str) -> PolicyConfig:
    return BUILTIN_POLICIES.get(policy_id, BUILTIN_POLICIES["balanced-v2"])
