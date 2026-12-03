export type TabId = 'workspace' | 'explorer' | 'challenge' | 'timeline' | 'review' | 'lab';

export interface HealthResponse {
  status: string;
  project: string;
  tagline: string;
  sqlite_wal: string;
  llm_configured: boolean;
  llm_model: string;
  embeddings_enabled: boolean;
  stats: {
    claims_total: number;
    current: number;
    disputed: number;
    superseded: number;
    warning: number;
    quarantined: number;
    open_reviews: number;
  };
}

export interface Source {
  id: string;
  name: string;
  source_type: string;
  trust_tier: 'HIGH' | 'MEDIUM' | 'LOW' | 'UNTRUSTED';
  metadata: Record<string, unknown>;
}

export interface Entity {
  id: string;
  name: string;
  entity_type: string;
  aliases: string[];
  cluster: string;
  created_at: string;
}

export interface PolicyConfig {
  id: string;
  name: string;
  description: string;
}

export interface ProposedClaim {
  temp_id: string;
  entity_name: string;
  entity_type: string;
  attribute: string;
  value: string;
  polarity: 'affirmative' | 'negative';
  context: string;
  valid_from?: string | null;
  valid_to?: string | null;
  valid_time_phrase?: string | null;
  date_precision: string;
  valid_time_uncertain: boolean;
  evidence_span: string;
  evidence_start: number;
  evidence_end: number;
  cue_type: 'none' | 'change' | 'correction' | 'negation' | 'refinement' | 'temporal_bounded';
  depends_on_claim_id?: string | null;
  dependency_reason?: string | null;
  clarification_needed?: string | null;
  validation_errors: string[];
  validated: boolean;
}

export interface ClaimVersion {
  id: string;
  claim_group_id: string;
  version: number;
  entity_id: string;
  entity_name: string;
  attribute: string;
  value: string;
  polarity: 'affirmative' | 'negative';
  context: string;
  valid_from?: string | null;
  valid_to?: string | null;
  date_precision: string;
  valid_time_uncertain: boolean;
  observation_id: string;
  evidence_span: string;
  source_id: string;
  status: 'current' | 'superseded' | 'quarantined' | 'disputed' | 'warning' | 'historical';
  confidence_label: 'HIGH' | 'MEDIUM' | 'LOW';
  confidence_score: number;
  confidence_components: { name: string; level: string; detail: string; weight: number }[];
  recorded_at: string;
  is_demo: boolean;
}

export interface DecisionRecord {
  id: string;
  observation_id: string;
  incoming_claim: ProposedClaim;
  candidates: {
    claim_id: string;
    entity_name: string;
    attribute: string;
    value: string;
    context: string;
    status: string;
    similarity_score: number;
    selection_reason: string;
  }[];
  comparison: {
    candidate_claim_id: string;
    value_relation: string;
    both_true_at_once: string;
    time_order: string;
    context_relation: string;
    source_rank: string;
  }[];
  rules_fired: { rule_id: string; name: string; matched: boolean; summary: string }[];
  temporal_analysis: Record<string, unknown>;
  context_analysis: Record<string, unknown>;
  confidence: {
    overall: 'HIGH' | 'MEDIUM' | 'LOW';
    score: number;
    stale: boolean;
    staleness_reason?: string | null;
    components: { name: string; level: string; detail: string }[];
  };
  internal_outcome: string;
  official_category: 'Coexist' | 'Replace' | 'Modify' | 'Reject' | 'Review';
  explanation: string;
  state_diff: { action: string; claim_id: string; summary: string }[];
  affected_dependencies: string[];
  policy_id: string;
  created_at: string;
  stages: { step: number; label: string; detail: string }[];
}

export interface ReviewItem {
  id: string;
  item_type: string;
  reason: string;
  question?: string | null;
  affected_claim_ids: string[];
  decision_id?: string | null;
  status: 'open' | 'resolved' | 'dismissed';
  resolution?: Record<string, unknown> | null;
  urgency: 'high' | 'medium' | 'low';
  created_at: string;
  resolved_at?: string | null;
}

export interface GraphNode {
  id: string;
  kind: string;
  label: string;
  position: { x: number; y: number; z: number };
  data: Record<string, any>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  source_handle?: string;
  target_handle?: string;
  relation_type: string;
  label: string;
  data: Record<string, any>;
}

export interface GraphResponse {
  zoom_level: 'mesh' | 'cluster' | 'memory';
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: Record<string, number>;
}

export interface ScenarioItem {
  id: string;
  title: string;
  badge: string;
  description: string;
  raw_text: string;
  source_id: string;
  reported_at: string;
  context_hint: string;
  claims: ProposedClaim[];
}
