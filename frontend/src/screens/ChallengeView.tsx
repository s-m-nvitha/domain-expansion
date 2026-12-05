import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Sparkles, Play, Plus, AlertCircle } from 'lucide-react';
import { api } from '../api';
import type { DecisionRecord, ProposedClaim, ScenarioItem, TabId } from '../types';
import { OutcomeBadge } from '../components/Badges';

interface ChallengeViewProps {
  initialText?: string;
  autoProcessNonce?: number;
  policyId: string;
  onNavigate: (tab: TabId) => void;
}

const PIPELINE_STEPS = [
  { step: 1, label: 'Input' },
  { step: 2, label: 'Extraction' },
  { step: 3, label: 'Validation' },
  { step: 4, label: 'Candidates' },
  { step: 5, label: 'Comparison' },
  { step: 6, label: 'Temporal' },
  { step: 7, label: 'Decision' },
  { step: 8, label: 'Commit' },
];

const DEFAULT_STATEMENT =
  'I moved to Bengaluru, Indiranagar, 100 Ft Rd today, and the Kestrel launch is now 24 December.';

function decisionHeadingColor(cat: string): string {
  switch (cat) {
    case 'Modify':
      return '#b49bf5';
    case 'Replace':
      return '#e5a95c';
    case 'Coexist':
      return '#6ee7b7';
    case 'Reject':
    case 'Review':
      return '#e56b7a';
    default:
      return '#eceef2';
  }
}

export const ChallengeView: React.FC<ChallengeViewProps> = ({
  initialText,
  autoProcessNonce,
  policyId,
  onNavigate,
}) => {
  const qc = useQueryClient();
  const [rawText, setRawText] = useState(initialText || DEFAULT_STATEMENT);
  const [sourceId, setSourceId] = useState('src-session-chat');
  const [reportedAt, setReportedAt] = useState('2026-12-03');
  const [contextHint, setContextHint] = useState('');
  const [observationId, setObservationId] = useState<string | undefined>(undefined);
  const [providerInfo, setProviderInfo] = useState<string>('ready');
  const [claims, setClaims] = useState<ProposedClaim[]>([]);
  const [decisions, setDecisions] = useState<DecisionRecord[]>([]);
  const [activeStage, setActiveStage] = useState<number>(1);
  const [committed, setCommitted] = useState(false);
  const [sentToReview, setSentToReview] = useState(false);
  const [editingRaw, setEditingRaw] = useState(false);
  const didInitialAutoRef = useRef(false);

  const metaQ = useQuery({ queryKey: ['metadata'], queryFn: api.metadata });
  const scenariosQ = useQuery({ queryKey: ['scenarios'], queryFn: api.scenarios });

  const animateToStage = (startFrom: number, target: number) => {
    let cur = Math.max(1, startFrom);
    setActiveStage(cur);
    const id = setInterval(() => {
      cur += 1;
      setActiveStage(cur);
      if (cur >= target) clearInterval(id);
    }, 95);
  };

  const runFullPreview = async (
    textToRun: string,
    src: string,
    repDate: string,
    ctxHint: string
  ) => {
    try {
      const ext = await api.extractObservation({
        raw_text: textToRun,
        source_id: src,
        reported_at: repDate,
        context_hint: ctxHint || undefined,
        use_llm: true,
      });
      setObservationId(ext.observation.id);
      setClaims(ext.extraction_run.proposals);
      setProviderInfo(`${ext.extraction_run.provider} · ${ext.extraction_run.model}`);
      const prev = await api.submitClaims({
        observation_id: ext.observation.id,
        raw_text: textToRun,
        source_id: src,
        reported_at: repDate,
        context_hint: ctxHint || undefined,
        policy_id: policyId,
        claims: ext.extraction_run.proposals,
        preview_only: true,
      });
      setDecisions(prev.decisions);
      setCommitted(false);
      setSentToReview(false);
      animateToStage(2, 7);
    } catch {
      // Allow manual evaluation retry
    }
  };

  // Run initial showcase or Workspace handoff automatically
  useEffect(() => {
    if (initialText) {
      setRawText(initialText);
      setClaims([]);
      setDecisions([]);
      setCommitted(false);
      setSentToReview(false);
      if (autoProcessNonce) {
        runFullPreview(initialText, sourceId, reportedAt, contextHint);
      }
      return;
    }
    if (!didInitialAutoRef.current) {
      didInitialAutoRef.current = true;
      runFullPreview(DEFAULT_STATEMENT, 'src-session-chat', '2026-12-03', '');
    }
  }, [initialText, autoProcessNonce]);

  const extractMut = useMutation({
    mutationFn: () =>
      api.extractObservation({
        raw_text: rawText,
        source_id: sourceId,
        reported_at: reportedAt,
        context_hint: contextHint || undefined,
        use_llm: true,
      }),
    onSuccess: (data) => {
      setObservationId(data.observation.id);
      setClaims(data.extraction_run.proposals);
      setProviderInfo(`${data.extraction_run.provider} · ${data.extraction_run.model}`);
      setDecisions([]);
      setCommitted(false);
      setSentToReview(false);
      setEditingRaw(false);
      animateToStage(1, 3);
    },
  });

  const previewMut = useMutation({
    mutationFn: () =>
      api.submitClaims({
        observation_id: observationId,
        raw_text: rawText,
        source_id: sourceId,
        reported_at: reportedAt,
        context_hint: contextHint || undefined,
        policy_id: policyId,
        claims,
        preview_only: true,
      }),
    onSuccess: (data) => {
      setDecisions(data.decisions);
      setCommitted(false);
      setSentToReview(false);
      animateToStage(3, 7);
    },
  });

  const commitMut = useMutation({
    mutationFn: (asReview: boolean) =>
      api.submitClaims({
        observation_id: observationId,
        raw_text: rawText,
        source_id: sourceId,
        reported_at: reportedAt,
        context_hint: contextHint || undefined,
        policy_id: policyId,
        claims,
        preview_only: false,
        send_to_review: asReview,
      }),
    onSuccess: (data, asReview) => {
      setDecisions(data.decisions);
      if (asReview) {
        setSentToReview(true);
        setCommitted(false);
      } else {
        setCommitted(true);
        setSentToReview(false);
        setActiveStage(8);
      }
      qc.invalidateQueries({ queryKey: ['health'] });
      qc.invalidateQueries({ queryKey: ['claims'] });
      qc.invalidateQueries({ queryKey: ['decisions'] });
      qc.invalidateQueries({ queryKey: ['reviews'] });
      qc.invalidateQueries({ queryKey: ['graph'] });
      qc.invalidateQueries({ queryKey: ['timeline'] });
    },
  });

  const loadScenario = async (sc: ScenarioItem) => {
    setRawText(sc.raw_text);
    setSourceId(sc.source_id);
    setReportedAt(sc.reported_at);
    setContextHint(sc.context_hint);
    setObservationId(undefined);
    setClaims(sc.claims);
    setDecisions([]);
    setCommitted(false);
    setSentToReview(false);
    setEditingRaw(false);
    try {
      const prev = await api.submitClaims({
        raw_text: sc.raw_text,
        source_id: sc.source_id,
        reported_at: sc.reported_at,
        context_hint: sc.context_hint || undefined,
        policy_id: policyId,
        claims: sc.claims,
        preview_only: true,
      });
      setDecisions(prev.decisions);
      animateToStage(3, 7);
    } catch {
      setActiveStage(3);
    }
  };

  const addManualClaim = () => {
    setClaims((prev) => [
      ...prev,
      {
        temp_id: `prop-${prev.length + 1}`,
        entity_name: 'Primary Project',
        entity_type: 'project',
        attribute: 'deadline',
        value: '',
        polarity: 'affirmative',
        context: contextHint || 'default',
        valid_from: reportedAt,
        date_precision: 'day',
        valid_time_uncertain: false,
        evidence_span: rawText,
        evidence_start: 0,
        evidence_end: rawText.length,
        cue_type: 'none',
        validation_errors: [],
        validated: true,
      },
    ]);
    setActiveStage(3);
  };

  const updateClaim = (idx: number, patch: Partial<ProposedClaim>) => {
    setClaims((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
    setDecisions([]);
    setCommitted(false);
    setSentToReview(false);
    setActiveStage(3);
  };

  // Highlighted quote spans inside rawText matching Claim A (lavender) and Claim B (amber)
  const highlightedObservation = useMemo(() => {
    if (!claims.length || editingRaw) return null;
    const ranges: { start: number; end: number; idx: number }[] = [];
    claims.forEach((c, idx) => {
      const span = c.evidence_span?.trim();
      if (!span) return;
      const pos = rawText.toLowerCase().indexOf(span.toLowerCase());
      if (pos >= 0) {
        ranges.push({ start: pos, end: pos + span.length, idx });
      }
    });
    if (!ranges.length) return null;
    ranges.sort((a, b) => a.start - b.start);

    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    ranges.forEach((r, ri) => {
      if (r.start < cursor) return;
      if (r.start > cursor) {
        nodes.push(<span key={`txt-${ri}`}>{rawText.slice(cursor, r.start)}</span>);
      }
      const bg = r.idx === 0 ? 'rgba(180, 155, 245, 0.25)' : 'rgba(229, 169, 92, 0.24)';
      const fg = r.idx === 0 ? '#e3d8ff' : '#fde2b8';
      nodes.push(
        <mark key={`hl-${ri}`} style={{ background: bg, color: fg, padding: '1px 2px', borderRadius: 2 }}>
          {rawText.slice(r.start, r.end)}
        </mark>
      );
      cursor = r.end;
    });
    if (cursor < rawText.length) {
      nodes.push(<span key="tail">{rawText.slice(cursor)}</span>);
    }
    return nodes;
  }, [rawText, claims, editingRaw]);

  const sources = metaQ.data?.sources || [];
  const scenarios = scenariosQ.data?.scenarios || [];
  const activeSource = sources.find((s) => s.id === sourceId);
  const columnHeadingStyle: React.CSSProperties = {
    fontSize: 10.5,
    color: '#e6ebf2',
    fontWeight: 600,
    letterSpacing: '0.06em',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 18px', height: '100%', overflow: 'auto' }}>
      {/* Scenario Shelf */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
        <span className="section-kicker">
          SCENARIO SHELF:
        </span>
        {scenarios.map((sc) => (
          <button
            key={sc.id}
            className="btn"
            style={{ padding: '4px 9px', fontSize: 11, borderRadius: 2 }}
            title={sc.description}
            onClick={() => loadScenario(sc)}
          >
            <OutcomeBadge value={sc.badge} />
            <span>{sc.title}</span>
          </button>
        ))}
      </div>

      {/* 8-Stage Pipeline Stepper */}
      <div className="panel" style={{ padding: '14px 18px', borderRadius: 2 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 8, position: 'relative' }}>
          {PIPELINE_STEPS.map((st, idx) => {
            const done = activeStage > st.step || (st.step === 8 && committed);
            const current = activeStage === st.step && !(st.step === 8 && committed);
            const detail =
              st.step === 1
                ? '1 message'
                : st.step === 2
                ? `${claims.length} claim${claims.length === 1 ? '' : 's'}`
                : st.step === 3
                ? `${claims.filter((c) => c.validated).length} passed`
                : st.step === 4
                ? `${decisions.reduce((acc, d) => acc + d.candidates.length, 0)} found`
                : st.step === 5
                ? `${decisions.reduce((acc, d) => acc + d.comparison.length, 0)} matched`
                : st.step === 6
                ? `${decisions.length} resolved`
                : st.step === 7
                ? decisions.map((d) => d.official_category.toLowerCase()).join(' · ') || 'pending'
                : committed
                ? 'committed'
                : sentToReview
                ? 'in review'
                : 'waiting';
            return (
              <div key={st.step} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', position: 'relative' }}>
                {idx < 7 && (
                  <div
                    style={{
                      position: 'absolute',
                      top: 9,
                      left: '55%',
                      width: '90%',
                      height: 1.5,
                      background: done ? 'var(--accent-mint)' : 'var(--border-hairline)',
                    }}
                  />
                )}
                <div
                  style={{
                    width: 19,
                    height: 19,
                    borderRadius: '50%',
                    zIndex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: done ? 'var(--accent-mint)' : current ? '#0b0c0e' : '#14171c',
                    border: `2px solid ${done || current ? 'var(--accent-mint)' : 'var(--border-strong)'}`,
                    boxShadow: current ? '0 0 0 5px rgba(110, 231, 183, 0.14)' : 'none',
                  }}
                >
                  {done && <Check size={10} color="#09130f" strokeWidth={3} />}
                  {current && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent-mint)' }} />}
                </div>
                <div style={{ fontSize: 11.5, fontWeight: 600, marginTop: 6 }}>{st.step} {st.label}</div>
                <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginTop: 1, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {detail}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3-Column Live Challenge Workspace */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.02fr 1.08fr 1fr', gap: 14, flex: 1, minHeight: 0 }}>
        {/* Column 1: Input & Extraction */}
        <div className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', borderRadius: 2 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div className="mono" style={columnHeadingStyle}>INPUT AND EXTRACTION</div>
              <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>stages 1–3 · {providerInfo}</div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn" style={{ padding: '4px 8px', fontSize: 10.5, borderRadius: 2 }} onClick={() => setEditingRaw((v) => !v)}>
                {editingRaw ? 'Highlight view' : 'Edit text'}
              </button>
              <button className="btn" style={{ padding: '4px 8px', fontSize: 10.5, borderRadius: 2 }} onClick={addManualClaim}>
                <Plus size={12} /> Manual Claim
              </button>
            </div>
          </div>

          {/* Highlighted Quote Span Box OR Editable Textarea */}
          {highlightedObservation && !editingRaw ? (
            <div
              onClick={() => setEditingRaw(true)}
              title="Click to edit input text"
              style={{
                background: '#0b0c0e',
                border: '1px solid var(--border-hairline)',
                borderRadius: 2,
                padding: '10px 12px',
                fontSize: 13.5,
                lineHeight: 1.5,
                cursor: 'text',
              }}
            >
              "{highlightedObservation}"
            </div>
          ) : (
            <textarea
              className="textarea"
              rows={3}
              autoFocus
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Enter an observation statement..."
              style={{
                borderRadius: 2,
                flexShrink: 0,
                minHeight: 82,
                padding: '10px 12px',
                fontSize: 13.5,
                lineHeight: 1.5,
                resize: 'vertical',
              }}
            />
          )}

          <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
            {observationId || 'draft'} · {activeSource?.source_type || 'chat'} · {activeSource?.name || sourceId} · {reportedAt}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 0.9fr', gap: 8 }}>
            <div>
              <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginBottom: 3 }}>SOURCE</div>
              <select className="select" style={{ borderRadius: 2 }} value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.trust_tier})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginBottom: 3 }}>REPORTED DATE</div>
              <input className="input mono" style={{ borderRadius: 2 }} type="date" value={reportedAt} onChange={(e) => setReportedAt(e.target.value)} />
            </div>
            <div>
              <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginBottom: 3 }}>CONTEXT HINT</div>
              <input className="input mono" style={{ borderRadius: 2 }} value={contextHint} onChange={(e) => setContextHint(e.target.value)} placeholder="default" />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" style={{ borderRadius: 2 }} onClick={() => extractMut.mutate()} disabled={extractMut.isPending || !rawText.trim()}>
              <Sparkles size={13} color="var(--accent-mint)" />
              {extractMut.isPending ? 'Extracting...' : '1. Extract & Validate'}
            </button>
            <button
              className="btn btn-primary"
              style={{ borderRadius: 2 }}
              onClick={() => previewMut.mutate()}
              disabled={previewMut.isPending || claims.length === 0}
            >
              <Play size={13} />
              {previewMut.isPending ? 'Evaluating...' : '2. Evaluate Engine'}
            </button>
          </div>

          {/* Extracted / Editable Claim Cards */}
          {claims.map((c, idx) => {
            const accentCol = idx === 0 ? '#b49bf5' : '#e5a95c';
            const spanChars =
              c.evidence_start >= 0 && c.evidence_end > c.evidence_start
                ? `chars ${c.evidence_start}–${c.evidence_end}`
                : `"${c.evidence_span.slice(0, 28)}${c.evidence_span.length > 28 ? '…' : ''}"`;
            return (
              <div
                key={c.temp_id + idx}
                className="panel-elevated"
                style={{
                  padding: 10,
                  borderRadius: 2,
                  borderColor: idx === 0 ? 'rgba(180, 155, 245, 0.45)' : 'rgba(229, 169, 92, 0.45)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span
                    className="badge"
                    style={{
                      color: accentCol,
                      borderColor: accentCol,
                      background: 'transparent',
                    }}
                  >
                    CLAIM {String.fromCharCode(65 + idx)}
                  </span>
                  <span className="mono" style={{ fontSize: 10.5, color: c.validated ? 'var(--accent-mint)' : 'var(--accent-amber)' }}>
                    {c.validated ? '✓ validated' : 'editable draft'}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '78px 1fr', gap: '4px 8px', alignItems: 'center' }}>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>entity</span>
                  <input className="input mono" style={{ padding: '3px 6px', fontSize: 11.5 }} value={c.entity_name} onChange={(e) => updateClaim(idx, { entity_name: e.target.value })} />

                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>attribute</span>
                  <input className="input mono" style={{ padding: '3px 6px', fontSize: 11.5 }} value={c.attribute} onChange={(e) => updateClaim(idx, { attribute: e.target.value })} />

                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>value</span>
                  <input className="input mono" style={{ padding: '3px 6px', fontSize: 11.5 }} value={c.value} onChange={(e) => updateClaim(idx, { value: e.target.value })} />

                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>valid from</span>
                  <input className="input mono" style={{ padding: '3px 6px', fontSize: 11.5 }} value={c.valid_from || c.valid_time_phrase || ''} onChange={(e) => updateClaim(idx, { valid_from: e.target.value || null, valid_time_phrase: e.target.value || null })} placeholder="YYYY-MM-DD or phrase" />

                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>context</span>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <input className="input mono" style={{ padding: '3px 6px', fontSize: 11 }} value={c.context} onChange={(e) => updateClaim(idx, { context: e.target.value })} />
                    <select className="select mono" style={{ padding: '3px 6px', fontSize: 11 }} value={c.cue_type} onChange={(e) => updateClaim(idx, { cue_type: e.target.value as any })}>
                      <option value="none">cue: none</option>
                      <option value="change">cue: change</option>
                      <option value="correction">cue: correction</option>
                      <option value="refinement">cue: refinement</option>
                      <option value="temporal_bounded">cue: bounded</option>
                      <option value="negation">cue: negation</option>
                    </select>
                  </div>

                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>evidence</span>
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>{spanChars}</div>
                </div>

                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--border-hairline)' }}>
                  schema {c.entity_name && c.attribute && c.value ? '✓' : '✗'} · span found {c.validated ? '✓' : 'check'} · entity resolved ✓
                </div>
              </div>
            );
          })}

          <div className="mono" style={{ marginTop: 'auto', fontSize: 10, color: 'var(--text-muted)' }}>
            Fail any check → quarantined, never committed.
          </div>
        </div>

        {/* Column 2: Candidates & Comparison */}
        <div className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', borderRadius: 2 }}>
          <div>
            <div className="mono" style={columnHeadingStyle}>CANDIDATES AND COMPARISON</div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>stages 4–6 · structured slot + temporal check</div>
          </div>

          {decisions.length === 0 && (
            <div style={{ color: 'var(--text-muted)', padding: '32px 12px', textAlign: 'center', fontSize: 12 }}>
              Extract or add a claim, then click <b style={{ color: 'var(--text-primary)' }}>2. Evaluate Engine</b> to inspect candidate memories and comparisons.
            </div>
          )}

          {decisions.map((dec, idx) => {
            const labelCol = idx === 0 ? 'var(--accent-lavender)' : 'var(--accent-amber)';
            return (
              <div key={dec.id + idx} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="mono" style={{ fontSize: 10.5, color: labelCol }}>
                  for claim {String.fromCharCode(65 + idx)}
                </div>
                {dec.candidates.length === 0 && (
                  <div className="panel-elevated mono" style={{ padding: 9, fontSize: 11, color: 'var(--text-muted)' }}>
                    No existing candidates in slot ({dec.incoming_claim.entity_name} · {dec.incoming_claim.attribute}) — independent addition.
                  </div>
                )}
                {dec.candidates.slice(0, 3).map((cand, ci) => (
                  <div
                    key={cand.claim_id}
                    className="panel-elevated"
                    style={{
                      padding: '8px 10px',
                      borderRadius: 2,
                      borderColor: ci === 0 ? 'rgba(236, 238, 242, 0.25)' : 'var(--border-hairline)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginRight: 8 }}>{cand.claim_id}</span>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{cand.value}</span>
                      </div>
                      <span className="mono" style={{ fontSize: 11.5, fontWeight: 600, color: ci === 0 ? 'var(--accent-mint)' : 'var(--text-secondary)' }}>
                        {cand.similarity_score.toFixed(2)}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>
                      {cand.selection_reason} · {cand.status}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}

          {/* Side-by-side Comparison Table across Claims */}
          {decisions.some((d) => d.comparison.length > 0) && (
            <div style={{ marginTop: 6, paddingTop: 10, borderTop: '1px solid var(--border-hairline)' }}>
              <div className="section-kicker" style={{ marginBottom: 8 }}>COMPARISON</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }} className="mono">
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-hairline)' }}>
                    <th style={{ textAlign: 'left', padding: '4px 6px', color: 'var(--text-muted)', fontWeight: 400 }} />
                    {decisions.map((d, di) =>
                      d.comparison[0] ? (
                        <th key={d.id} style={{ textAlign: 'left', padding: '4px 6px', color: di === 0 ? 'var(--accent-lavender)' : 'var(--accent-amber)', fontWeight: 600 }}>
                          {String.fromCharCode(65 + di)} vs {d.comparison[0].candidate_claim_id}
                        </th>
                      ) : null
                    )}
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ['value relation', 'value_relation'],
                      ['both true at once', 'both_true_at_once'],
                      ['time order', 'time_order'],
                      ['context', 'context_relation'],
                      ['source rank', 'source_rank'],
                    ] as const
                  ).map(([label, field]) => (
                    <tr key={field} style={{ borderBottom: '1px solid rgba(36, 40, 48, 0.55)' }}>
                      <td style={{ padding: '5px 6px', color: 'var(--text-muted)' }}>{label}</td>
                      {decisions.map((d) =>
                        d.comparison[0] ? (
                          <td key={d.id + field} style={{ padding: '5px 6px', color: 'var(--text-primary)' }}>
                            {d.comparison[0][field]}
                          </td>
                        ) : null
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="mono" style={{ marginTop: 'auto', fontSize: 10, color: 'var(--text-muted)' }}>
            Scores are retrieval similarity, not truth.
          </div>
        </div>

        {/* Column 3: Decision Cards */}
        <div className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', borderRadius: 2 }}>
          <div>
            <div className="mono" style={columnHeadingStyle}>DECISION CARDS</div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
              stages 7–8 · {committed ? 'committed' : sentToReview ? 'sent to review' : 'review before commit'}
            </div>
          </div>

          {decisions.map((dec) => {
            const catUpper = dec.official_category.toUpperCase();
            const headingCol = decisionHeadingColor(dec.official_category);
            return (
              <div
                key={dec.id}
                className="panel-elevated"
                style={{
                  padding: 14,
                  borderRadius: 2,
                  borderColor:
                    dec.official_category === 'Replace'
                      ? 'rgba(229, 169, 92, 0.5)'
                      : dec.official_category === 'Modify'
                      ? 'rgba(180, 155, 245, 0.5)'
                      : dec.official_category === 'Reject' || dec.official_category === 'Review'
                      ? 'rgba(229, 107, 122, 0.5)'
                      : 'rgba(110, 231, 183, 0.45)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4 }}>
                  <div className="display-font" style={{ fontSize: 22, fontWeight: 700, color: headingCol, letterSpacing: '0.03em' }}>
                    {catUpper}
                  </div>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {dec.id}
                  </span>
                </div>

                <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 10 }}>{dec.explanation}</div>

                <div className="section-kicker" style={{ marginBottom: 4 }}>RULES APPLIED</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {dec.rules_fired
                    .filter((r) => r.matched)
                    .map((r) => (
                      <div key={r.rule_id} className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{r.rule_id}</span> {r.summary}
                      </div>
                    ))}
                </div>

                <div className="section-kicker" style={{ marginTop: 10, marginBottom: 4 }}>WHAT CHANGES IN MEMORY</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {dec.state_diff.map((sd, i) => (
                    <div key={i} className="mono" style={{ fontSize: 11 }}>
                      <span
                        style={{
                          color:
                            sd.action === 'create'
                              ? 'var(--accent-mint)'
                              : sd.action.includes('flag')
                              ? 'var(--accent-amber)'
                              : 'var(--text-secondary)',
                        }}
                      >
                        {sd.action === 'create' ? '+' : sd.action.includes('flag') ? '!' : '~'}
                      </span>{' '}
                      {sd.summary}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}

          {decisions.length > 0 && (
            <div style={{ marginTop: 'auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                className="btn btn-primary"
                style={{ borderRadius: 2 }}
                onClick={() => commitMut.mutate(false)}
                disabled={commitMut.isPending || committed || sentToReview}
              >
                {committed
                  ? 'Committed ✓'
                  : commitMut.isPending
                  ? 'Committing...'
                  : `Commit ${decisions.length} decision${decisions.length > 1 ? 's' : ''}`}
              </button>
              <button
                className="btn"
                style={{ borderRadius: 2 }}
                onClick={() => (committed ? onNavigate('explorer') : sentToReview ? onNavigate('review') : commitMut.mutate(true))}
                disabled={commitMut.isPending}
              >
                {committed ? 'Inspect in Graph →' : sentToReview ? 'Open Review Center →' : 'Send to review'}
              </button>
            </div>
          )}

          {commitMut.isError && (
            <div className="mono" style={{ color: 'var(--accent-rose)', fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertCircle size={13} /> {(commitMut.error as Error).message}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
