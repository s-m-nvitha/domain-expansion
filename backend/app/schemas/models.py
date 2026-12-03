"""Core typed domain models, enums, and API schemas for DOMAIN EXPANSION."""

from __future__ import annotations

from enum import Enum
from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


class TrustTier(str, Enum):
    HIGH = "HIGH"
    MEDIUM = "MEDIUM"
    LOW = "LOW"
    UNTRUSTED = "UNTRUSTED"


class Cardinality(str, Enum):
    SINGLE = "single"
    MULTI = "multi"


class AttributeKind(str, Enum):
    STATE = "state"
    EVENT = "event"


class DatePrecision(str, Enum):
    INSTANT = "instant"
    DAY = "day"
    MONTH = "month"
    YEAR = "year"
    UNKNOWN = "unknown"


class ClaimStatus(str, Enum):
    CURRENT = "current"
    SUPERSEDED = "superseded"
    QUARANTINED = "quarantined"
    DISPUTED = "disputed"
    WARNING = "warning"
    HISTORICAL = "historical"


class RelationType(str, Enum):
    REPLACED_BY = "REPLACED_BY"
    REFINES = "REFINES"
    CONFLICTS_WITH = "CONFLICTS_WITH"
    CORROBORATED_BY = "CORROBORATED_BY"
    QUARANTINED_BY = "QUARANTINED_BY"
    DEPENDS_ON = "DEPENDS_ON"
    SUPPORTED_BY = "SUPPORTED_BY"
    COEXISTS_WITH = "COEXISTS_WITH"


class InternalOutcome(str, Enum):
    ADD = "ADD"
    COEXIST = "COEXIST"
    CORROBORATE = "CORROBORATE"
    SUPERSEDE = "SUPERSEDE"
    CORRECT = "CORRECT"
    REFINE = "REFINE"
    QUARANTINE = "QUARANTINE"
    CONFLICT = "CONFLICT"
    NEEDS_REVIEW = "NEEDS_REVIEW"


class OfficialCategory(str, Enum):
    COEXIST = "Coexist"
    REPLACE = "Replace"
    MODIFY = "Modify"
    REJECT = "Reject"
    REVIEW = "Review"


OUTCOME_TO_CATEGORY: dict[InternalOutcome, OfficialCategory] = {
    InternalOutcome.ADD: OfficialCategory.COEXIST,
    InternalOutcome.COEXIST: OfficialCategory.COEXIST,
    InternalOutcome.CORROBORATE: OfficialCategory.COEXIST,
    InternalOutcome.SUPERSEDE: OfficialCategory.REPLACE,
    InternalOutcome.CORRECT: OfficialCategory.REPLACE,
    InternalOutcome.REFINE: OfficialCategory.MODIFY,
    InternalOutcome.QUARANTINE: OfficialCategory.REJECT,
    InternalOutcome.CONFLICT: OfficialCategory.REVIEW,
    InternalOutcome.NEEDS_REVIEW: OfficialCategory.REVIEW,
}


class ConfidenceLevel(str, Enum):
    HIGH = "HIGH"
    MEDIUM = "MEDIUM"
    LOW = "LOW"


class EventType(str, Enum):
    OBSERVATION_CREATED = "OBSERVATION_CREATED"
    CLAIM_PROPOSED = "CLAIM_PROPOSED"
    CLAIM_CONFIRMED = "CLAIM_CONFIRMED"
    CLAIM_ADDED = "CLAIM_ADDED"
    CLAIM_REFINED = "CLAIM_REFINED"
    CLAIM_REPLACED = "CLAIM_REPLACED"
    CLAIM_CORRECTED = "CLAIM_CORRECTED"
    CLAIM_CORROBORATED = "CLAIM_CORROBORATED"
    CLAIM_QUARANTINED = "CLAIM_QUARANTINED"
    CONFLICT_RECORDED = "CONFLICT_RECORDED"
    DEPENDENCY_FLAGGED = "DEPENDENCY_FLAGGED"
    REVIEW_CREATED = "REVIEW_CREATED"
    REVIEW_RESOLVED = "REVIEW_RESOLVED"


class ReviewItemType(str, Enum):
    CONFLICT = "conflict"
    UNCERTAIN_DATE = "uncertain_date"
    UNKNOWN_ATTRIBUTE = "unknown_attribute"
    DEPENDENCY_WARNING = "dependency_warning"
    MISSING_EVIDENCE = "missing_evidence"
    CLARIFICATION_QUESTION = "clarification_question"
    QUARANTINED_PROPOSAL = "quarantined_proposal"


class ReviewStatus(str, Enum):
    OPEN = "open"
    RESOLVED = "resolved"
    DISMISSED = "dismissed"


class Source(BaseModel):
    id: str
    name: str
    source_type: str
    trust_tier: TrustTier
    metadata: dict[str, Any] = Field(default_factory=dict)


class Entity(BaseModel):
    id: str
    name: str
    entity_type: str = "concept"
    aliases: list[str] = Field(default_factory=list)
    cluster: str = "General"
    created_at: str = ""


class AttributeSpec(BaseModel):
    name: str
    cardinality: Cardinality = Cardinality.SINGLE
    kind: AttributeKind = AttributeKind.STATE
    change_cues: list[str] = Field(default_factory=list)
    correction_cues: list[str] = Field(default_factory=list)
    closes_attributes: list[str] = Field(default_factory=list)
    freshness_days: Optional[int] = None
    implication_warning: Optional[str] = None
    description: str = ""


class Observation(BaseModel):
    id: str
    raw_text: str
    source_id: str
    reported_at: str
    recorded_at: str
    entered_by: str = "user"
    context_hint: Optional[str] = None
    is_demo: bool = False


class ProposedClaim(BaseModel):
    temp_id: str = "prop-1"
    entity_name: str
    entity_type: str = "concept"
    attribute: str
    value: str
    polarity: Literal["affirmative", "negative"] = "affirmative"
    context: str = "default"
    valid_from: Optional[str] = None
    valid_to: Optional[str] = None
    valid_time_phrase: Optional[str] = None
    date_precision: DatePrecision = DatePrecision.DAY
    valid_time_uncertain: bool = False
    evidence_span: str = ""
    evidence_start: int = -1
    evidence_end: int = -1
    cue_type: Literal["none", "change", "correction", "negation", "refinement", "temporal_bounded"] = "none"
    depends_on_claim_id: Optional[str] = None
    dependency_reason: Optional[str] = None
    clarification_needed: Optional[str] = None
    validation_errors: list[str] = Field(default_factory=list)
    validated: bool = False


class ExtractionRun(BaseModel):
    id: str
    observation_id: str
    provider: str
    model: str
    proposals: list[ProposedClaim] = Field(default_factory=list)
    validation_results: dict[str, Any] = Field(default_factory=dict)
    created_at: str


class ConfidenceComponent(BaseModel):
    name: str
    level: ConfidenceLevel
    detail: str
    weight: float = 0.2


class ConfidenceAssessment(BaseModel):
    overall: ConfidenceLevel
    score: float
    stale: bool = False
    staleness_reason: Optional[str] = None
    components: list[ConfidenceComponent] = Field(default_factory=list)


class ClaimVersion(BaseModel):
    id: str
    claim_group_id: str
    version: int
    entity_id: str
    entity_name: str
    attribute: str
    value: str
    polarity: Literal["affirmative", "negative"] = "affirmative"
    context: str = "default"
    valid_from: Optional[str] = None
    valid_to: Optional[str] = None
    date_precision: DatePrecision = DatePrecision.DAY
    valid_time_uncertain: bool = False
    observation_id: str
    evidence_span: str
    evidence_start: int = -1
    evidence_end: int = -1
    source_id: str
    status: ClaimStatus = ClaimStatus.CURRENT
    confidence_label: ConfidenceLevel = ConfidenceLevel.MEDIUM
    confidence_score: float = 0.7
    confidence_components: list[ConfidenceComponent] = Field(default_factory=list)
    recorded_at: str
    is_demo: bool = False


class Relation(BaseModel):
    id: str
    source_claim_id: str
    target_claim_id: str
    relation_type: RelationType
    decision_id: str
    reason: str
    evidence_quote: str = ""
    created_at: str


class DependencyLink(BaseModel):
    id: str
    dependent_claim_id: str
    depends_on_claim_id: str
    dependency_reason: str
    flagged: bool = False
    created_at: str


class EventRecord(BaseModel):
    id: str
    event_type: EventType
    affected_claim_ids: list[str]
    recorded_at: str
    actor: str
    policy_id: str
    decision_id: Optional[str] = None
    payload: dict[str, Any] = Field(default_factory=dict)


class RuleFired(BaseModel):
    rule_id: str
    name: str
    matched: bool
    summary: str


class CandidateMatch(BaseModel):
    claim_id: str
    entity_name: str
    attribute: str
    value: str
    context: str
    status: ClaimStatus
    valid_from: Optional[str] = None
    valid_to: Optional[str] = None
    similarity_score: float
    selection_reason: str


class ComparisonRow(BaseModel):
    candidate_claim_id: str
    value_relation: str
    both_true_at_once: str
    time_order: str
    context_relation: str
    source_rank: str


class StateDiffItem(BaseModel):
    action: Literal["create", "supersede", "correct", "refine", "corroborate", "quarantine", "flag_dependency", "flag_conflict", "review"]
    claim_id: str
    summary: str


class DecisionRecord(BaseModel):
    id: str
    observation_id: str
    incoming_claim: ProposedClaim
    candidates: list[CandidateMatch] = Field(default_factory=list)
    comparison: list[ComparisonRow] = Field(default_factory=list)
    rules_fired: list[RuleFired] = Field(default_factory=list)
    temporal_analysis: dict[str, Any] = Field(default_factory=dict)
    context_analysis: dict[str, Any] = Field(default_factory=dict)
    confidence: ConfidenceAssessment
    internal_outcome: InternalOutcome
    official_category: OfficialCategory
    explanation: str
    state_diff: list[StateDiffItem] = Field(default_factory=list)
    affected_dependencies: list[str] = Field(default_factory=list)
    policy_id: str
    created_at: str
    stages: list[dict[str, Any]] = Field(default_factory=list)


class ReviewItem(BaseModel):
    id: str
    item_type: ReviewItemType
    reason: str
    question: Optional[str] = None
    affected_claim_ids: list[str] = Field(default_factory=list)
    decision_id: Optional[str] = None
    status: ReviewStatus = ReviewStatus.OPEN
    resolution: Optional[dict[str, Any]] = None
    urgency: Literal["high", "medium", "low"] = "medium"
    created_at: str
    resolved_at: Optional[str] = None


class PolicyConfig(BaseModel):
    id: str
    name: str
    description: str
    source_trust_ranks: dict[TrustTier, int] = Field(
        default_factory=lambda: {
            TrustTier.HIGH: 3,
            TrustTier.MEDIUM: 2,
            TrustTier.LOW: 1,
            TrustTier.UNTRUSTED: 0,
        }
    )
    require_grounding_span: bool = True
    quarantine_untrusted_sources: bool = True
    respect_context_separation: bool = True
    respect_multi_value_cardinality: bool = True
    distinguish_refinement: bool = True
    distinguish_correction_vs_change: bool = True
    prevent_out_of_order_overwrite: bool = True
    use_source_authority_tiebreak: bool = True
    flag_ambiguous_dates_for_review: bool = True
    flag_unknown_attributes_for_review: bool = True
    flag_dependents_on_change: bool = True
    newest_always_wins_mode: bool = False
    similarity_overwrite_threshold: Optional[float] = None
    cautious_mode: bool = False
    default_freshness_days: int = 180
    change_cue_vocabulary: list[str] = Field(
        default_factory=lambda: [
            "started using",
            "switched to",
            "moved to",
            "now",
            "upgraded to",
            "migrated to",
            "changed to",
            "replaced with",
            "stopped",
            "no longer",
            "from now on",
        ]
    )
    correction_cue_vocabulary: list[str] = Field(
        default_factory=lambda: [
            "was incorrect",
            "actually",
            "never actually",
            "mistake",
            "correction",
            "typo",
            "misstated",
            "not true",
            "erroneous",
            "wrongly recorded",
        ]
    )


# --- API Request & Response Schemas ---

class ObservationCreateRequest(BaseModel):
    raw_text: str = Field(min_length=1, max_length=4000)
    source_id: str = "src-user-direct"
    reported_at: Optional[str] = None
    entered_by: str = "user"
    context_hint: Optional[str] = None
    use_llm: bool = True


class ClaimSubmitRequest(BaseModel):
    observation_id: Optional[str] = None
    raw_text: Optional[str] = None
    source_id: str = "src-user-direct"
    reported_at: Optional[str] = None
    context_hint: Optional[str] = None
    policy_id: str = "balanced-v2"
    claims: list[ProposedClaim]
    preview_only: bool = False
    send_to_review: bool = False


class RetrievalQueryRequest(BaseModel):
    query: str = Field(min_length=1)
    valid_at: Optional[str] = None
    known_at: Optional[str] = None
    context: Optional[str] = None
    include_quarantined: bool = False


class ReviewResolveRequest(BaseModel):
    action: Literal["replace", "modify", "coexist", "reject", "confirm_dependent", "answer_question", "register_attribute", "dismiss"]
    winning_claim_id: Optional[str] = None
    new_context: Optional[str] = None
    merged_value: Optional[str] = None
    answer_text: Optional[str] = None
    note: str = ""
    actor: str = "user"


class ReplayRequest(BaseModel):
    dataset_id: str = "demo-12"
    policy_ids: list[str] = Field(default_factory=lambda: ["balanced-v2", "recency-first", "similarity-only", "cautious"])
    include_human_resolutions: bool = False
