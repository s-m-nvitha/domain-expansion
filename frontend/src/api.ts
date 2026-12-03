import type {
  ClaimVersion,
  DecisionRecord,
  Entity,
  GraphResponse,
  HealthResponse,
  PolicyConfig,
  ProposedClaim,
  ReviewItem,
  ScenarioItem,
  Source,
} from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(body || `API error ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),
  metadata: () =>
    request<{ sources: Source[]; entities: Entity[]; attributes: any[]; policies: PolicyConfig[] }>('/api/metadata'),
  claims: () => request<{ claims: ClaimVersion[] }>('/api/claims'),
  claimDetail: (id: string) => request<any>(`/api/claims/${encodeURIComponent(id)}`),
  decisions: (limit = 40) => request<{ decisions: DecisionRecord[] }>(`/api/decisions?limit=${limit}`),
  graph: (params: { zoom_level: string; entity?: string; cluster?: string; context?: string; status?: string; relation?: string }) => {
    const q = new URLSearchParams();
    q.set('zoom_level', params.zoom_level);
    if (params.entity) q.set('entity', params.entity);
    if (params.cluster) q.set('cluster', params.cluster);
    if (params.context && params.context !== 'all') q.set('context', params.context);
    if (params.status && params.status !== 'all') q.set('status', params.status);
    if (params.relation && params.relation !== 'all') q.set('relation', params.relation);
    return request<GraphResponse>(`/api/graph?${q.toString()}`);
  },
  timeline: (params: { valid_at?: string; known_at?: string; diff_from?: string; diff_to?: string }) => {
    const q = new URLSearchParams();
    if (params.valid_at) q.set('valid_at', params.valid_at);
    if (params.known_at) q.set('known_at', params.known_at);
    if (params.diff_from) q.set('diff_from', params.diff_from);
    if (params.diff_to) q.set('diff_to', params.diff_to);
    return request<any>(`/api/timeline?${q.toString()}`);
  },
  reviews: (status?: string) =>
    request<{ reviews: ReviewItem[]; claims_by_id: Record<string, ClaimVersion>; sources: Record<string, Source> }>(
      status ? `/api/reviews?status=${encodeURIComponent(status)}` : '/api/reviews'
    ),
  resolveReview: (id: string, body: Record<string, unknown>) =>
    request<{ review: ReviewItem }>(`/api/reviews/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  extractObservation: (body: {
    raw_text: string;
    source_id: string;
    reported_at?: string;
    context_hint?: string;
    use_llm: boolean;
  }) =>
    request<any>('/api/observations/extract', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  submitClaims: (body: {
    observation_id?: string;
    raw_text?: string;
    source_id: string;
    reported_at?: string;
    context_hint?: string;
    policy_id: string;
    claims: ProposedClaim[];
    preview_only: boolean;
    send_to_review?: boolean;
  }) =>
    request<{
      observation: any;
      preview_only: boolean;
      decisions: DecisionRecord[];
      created_claims: ClaimVersion[];
      created_reviews: ReviewItem[];
    }>('/api/claims/submit', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  retrieve: (body: { query: string; valid_at?: string; known_at?: string; context?: string; include_quarantined?: boolean }) =>
    request<any>('/api/retrieval/query', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  replayDatasets: () => request<{ datasets: any[] }>('/api/replay/datasets'),
  runReplay: (body: { dataset_id: string; policy_ids: string[] }) =>
    request<any>('/api/replay/run', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  runEvaluation: (policy_id = 'balanced-v2') => request<any>(`/api/evaluation/run?policy_id=${encodeURIComponent(policy_id)}`),
  scenarios: () => request<{ scenarios: ScenarioItem[] }>('/api/demo/scenarios'),
  resetDemo: () => request<any>('/api/demo/reset', { method: 'POST' }),
};
