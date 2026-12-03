import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, X, HelpCircle, FlaskConical } from 'lucide-react';
import { api } from '../api';
import { OutcomeBadge, statusColor } from '../components/Badges';

interface LabViewProps {
  onReplayInChallenge?: (rawText: string) => void;
}

const POLICY_META: Record<string, { subtitle: string; color: string; border: string }> = {
  'balanced-v2': { subtitle: 'current policy', color: '#6ee7b7', border: 'rgba(110, 231, 183, 0.55)' },
  'recency-first': { subtitle: 'newest always wins', color: '#e5a95c', border: 'rgba(229, 169, 92, 0.55)' },
  'similarity-only': { subtitle: 'vector score only', color: '#e56b7a', border: 'rgba(229, 107, 122, 0.48)' },
  cautious: { subtitle: 'ask when unsure', color: '#7aa2f7', border: 'rgba(122, 162, 247, 0.55)' },
};

export const LabView: React.FC<LabViewProps> = ({ onReplayInChallenge }) => {
  const [datasetId, setDatasetId] = useState('demo-12');
  const [selectedStepIdx, setSelectedStepIdx] = useState(10); // Default to Diwali week failure example in demo-12
  const [subTab, setSubTab] = useState<'replay' | 'eval'>('replay');
  const [compareLeft, setCompareLeft] = useState('balanced-v2');
  const [compareRight, setCompareRight] = useState('recency-first');

  const datasetsQ = useQuery({ queryKey: ['replayDatasets'], queryFn: api.replayDatasets });
  const replayQ = useQuery({
    queryKey: ['replay', datasetId],
    queryFn: () =>
      api.runReplay({
        dataset_id: datasetId,
        policy_ids: ['balanced-v2', 'recency-first', 'similarity-only', 'cautious'],
      }),
  });
  const evalQ = useQuery({
    queryKey: ['evaluation'],
    queryFn: () => api.runEvaluation('balanced-v2'),
    enabled: subTab === 'eval',
  });

  const replay = replayQ.data;
  const policies = replay?.policies || {};
  const matrix: any[] = replay?.decision_matrix || [];
  const selectedRow = matrix[Math.min(selectedStepIdx, Math.max(matrix.length - 1, 0))];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 18, height: '100%', overflow: 'auto' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1 className="display-font" style={{ margin: 0, fontSize: 22, fontWeight: 600 }}>
            Same inputs, different rules
          </h1>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            {replay?.description || 'Replay ordered inputs from an empty store across competing policies (live store unchanged).'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <div className="panel" style={{ display: 'flex', padding: 2, gap: 2 }}>
            <button
              className="btn"
              style={{ border: 'none', padding: '5px 10px', fontSize: 11, background: subTab === 'replay' ? 'var(--text-primary)' : 'transparent', color: subTab === 'replay' ? '#0b0c0e' : 'var(--text-secondary)' }}
              onClick={() => setSubTab('replay')}
            >
              Policy Replay
            </button>
            <button
              className="btn"
              style={{ border: 'none', padding: '5px 10px', fontSize: 11, background: subTab === 'eval' ? 'var(--text-primary)' : 'transparent', color: subTab === 'eval' ? '#0b0c0e' : 'var(--text-secondary)' }}
              onClick={() => setSubTab('eval')}
            >
              Evaluation Suite
            </button>
          </div>
          <span className="badge badge-amber">SYNTHETIC · sandbox replay</span>
        </div>
      </div>

      {subTab === 'replay' && (
        <>
          {/* Dataset switcher */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>REPLAY SET:</span>
            {(datasetsQ.data?.datasets || []).map((ds) => (
              <button
                key={ds.id}
                className={`btn ${datasetId === ds.id ? 'btn-primary' : ''}`}
                style={{ padding: '4px 10px', fontSize: 11 }}
                onClick={() => {
                  setDatasetId(ds.id);
                  setSelectedStepIdx(ds.id === 'demo-12' ? 10 : ds.step_count - 1);
                }}
              >
                {ds.name} ({ds.step_count})
              </button>
            ))}
          </div>

          {/* Policy Summary Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
            {(['balanced-v2', 'recency-first', 'similarity-only', 'cautious'] as const).map((pid) => {
              const p = policies[pid];
              if (!p) return null;
              const meta = POLICY_META[pid] || { subtitle: p.policy_name, color: '#eceef2', border: 'var(--border-hairline)' };
              return (
                <div key={pid} className="panel" style={{ padding: '14px 16px', borderColor: meta.border }}>
                  <div className="mono" style={{ fontSize: 13.5, fontWeight: 600, color: meta.color }}>{pid}</div>
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2, marginBottom: 14 }}>
                    {meta.subtitle}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
                    <div>
                      <div className="display-font" style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.1 }}>
                        {p.match_labels}/{p.total_steps}
                      </div>
                      <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>match labels</div>
                    </div>
                    <div>
                      <div className="display-font" style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.1 }}>
                        {p.wrong_writes}
                      </div>
                      <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>wrong writes</div>
                    </div>
                    <div>
                      <div className="display-font" style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.1 }}>
                        {p.sent_to_review}
                      </div>
                      <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>sent to review</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Decision Matrix + Diff Inspector */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 345px', gap: 14, alignItems: 'stretch' }}>
            <div className="panel" style={{ padding: '14px 16px', overflowX: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div className="mono" style={{ fontSize: 10.5, letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
                  DECISION BY DECISION
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  showing {matrix.length} of {matrix.length}
                </div>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid var(--border-hairline)' }}>
                    <th style={{ padding: '7px 10px' }}>input</th>
                    <th style={{ padding: '7px 10px' }}>expected</th>
                    <th style={{ padding: '7px 10px' }}>balanced-v2</th>
                    <th style={{ padding: '7px 10px' }}>recency-first</th>
                    <th style={{ padding: '7px 10px' }}>similarity-only</th>
                    <th style={{ padding: '7px 10px' }}>cautious</th>
                  </tr>
                </thead>
                <tbody>
                  {matrix.map((row, idx) => {
                    const isSel = selectedStepIdx === idx;
                    const anyFailed = (['balanced-v2', 'recency-first', 'similarity-only', 'cautious'] as const).some(
                      (pid) => row.outcomes?.[pid] && !row.outcomes[pid].matched_expected,
                    );
                    const rowBorderColor = isSel ? (anyFailed ? 'rgba(229, 107, 122, 0.72)' : 'rgba(110, 231, 183, 0.55)') : undefined;
                    return (
                      <tr
                        key={row.step_id}
                        style={{
                          cursor: 'pointer',
                          borderBottom: '1px solid rgba(36, 40, 48, 0.45)',
                          background: isSel ? (anyFailed ? 'rgba(229, 107, 122, 0.08)' : 'rgba(110, 231, 183, 0.06)') : 'transparent',
                          outline: rowBorderColor ? `1px solid ${rowBorderColor}` : undefined,
                          outlineOffset: '-1px',
                        }}
                        onClick={() => setSelectedStepIdx(idx)}
                      >
                        <td style={{ padding: '11px 10px', fontWeight: 500 }}>{row.label}</td>
                        <td style={{ padding: '11px 10px' }}><OutcomeBadge value={row.expected_category} /></td>
                        {(['balanced-v2', 'recency-first', 'similarity-only', 'cautious'] as const).map((pid) => {
                          const out = row.outcomes?.[pid];
                          if (!out) return <td key={pid} />;
                          return (
                            <td key={pid} style={{ padding: '11px 10px' }}>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <OutcomeBadge value={out.official_category} />
                                {out.matched_expected ? (
                                  <Check size={12} color="var(--accent-mint)" />
                                ) : out.official_category === 'Review' ? (
                                  <HelpCircle size={12} color="var(--accent-blue)" />
                                ) : (
                                  <X size={12} color="var(--accent-rose)" />
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Right Inspector */}
            {(() => {
              const allPids = ['balanced-v2', 'recency-first', 'similarity-only', 'cautious'] as const;
              const divergingPid =
                allPids.find((pid) => selectedRow?.outcomes?.[pid] && !selectedRow.outcomes[pid].matched_expected) || 'recency-first';
              const balancedOut = selectedRow?.outcomes?.['balanced-v2'];
              const divergeOut = selectedRow?.outcomes?.[divergingPid];
              const hasDivergence = Boolean(selectedRow && allPids.some((pid) => selectedRow.outcomes?.[pid] && !selectedRow.outcomes[pid].matched_expected));
              return (
                <div
                  className="panel"
                  style={{
                    padding: '16px 18px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                    borderColor: hasDivergence ? 'rgba(229, 107, 122, 0.52)' : 'var(--border-hairline)',
                  }}
                >
                  <div className="mono" style={{ fontSize: 10.5, letterSpacing: '0.06em', color: hasDivergence ? 'var(--accent-rose)' : 'var(--accent-mint)' }}>
                    {hasDivergence ? 'FAILURE EXAMPLE' : 'STEP INSPECTOR'}
                  </div>

                  {selectedRow && (
                    <>
                      <div className="display-font" style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.3 }}>
                        "{selectedRow.label}"
                      </div>

                      <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 12 }}>
                        <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 5 }}>expected</div>
                        <div style={{ marginBottom: 6 }}><OutcomeBadge value={selectedRow.expected_category} /></div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{selectedRow.expected_reason}</div>
                      </div>

                      {balancedOut && (
                        <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                            <span className="mono" style={{ fontSize: 10, color: 'var(--accent-mint)' }}>balanced-v2 did</span>
                            {balancedOut.rules_fired?.[0] && (
                              <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{balancedOut.rules_fired[0]}</span>
                            )}
                          </div>
                          <div style={{ marginBottom: 6 }}><OutcomeBadge value={balancedOut.official_category} /></div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{balancedOut.explanation}</div>
                        </div>
                      )}

                      {divergeOut && divergingPid !== 'balanced-v2' && (
                        <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                            <span className="mono" style={{ fontSize: 10, color: divergeOut.matched_expected ? 'var(--text-muted)' : 'var(--accent-amber)' }}>
                              {divergingPid} did
                            </span>
                            {divergeOut.rules_fired?.[0] && (
                              <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{divergeOut.rules_fired[0]}</span>
                            )}
                          </div>
                          <div style={{ marginBottom: 6 }}><OutcomeBadge value={divergeOut.official_category} /></div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{divergeOut.explanation}</div>

                          {Array.isArray(divergeOut.state_diff) && divergeOut.state_diff.length > 0 && (
                            <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--border-hairline)' }}>
                              <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>
                                resulting state difference ({divergingPid})
                              </div>
                              <div className="mono" style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 3 }}>
                                {balancedOut?.state_diff?.[0]?.summary && (
                                  <span style={{ color: 'var(--text-secondary)' }}>expected: {balancedOut.state_diff[0].summary}</span>
                                )}
                                {divergeOut.state_diff.map((sd: any, sIdx: number) => (
                                  <span key={sIdx} style={{ color: sd.action === 'supersede' || !divergeOut.matched_expected ? 'var(--accent-rose)' : 'var(--text-secondary)' }}>
                                    {sd.action}: {sd.summary}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      <button
                        className="btn mono"
                        style={{ marginTop: 'auto', width: '100%', justifyContent: 'center', padding: '9px 12px', fontSize: 11 }}
                        disabled={!onReplayInChallenge}
                        onClick={() => onReplayInChallenge?.(selectedRow.raw_text)}
                      >
                        Replay this input step by step
                      </button>
                    </>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Side-by-Side Visual Final Memory State Comparison */}
          <div className="panel" style={{ padding: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                FINAL MEMORY STATE COMPARISON (same input sequence)
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <select className="select mono" style={{ width: 140, padding: '3px 6px', fontSize: 11 }} value={compareLeft} onChange={(e) => setCompareLeft(e.target.value)}>
                  <option value="balanced-v2">balanced-v2</option>
                  <option value="recency-first">recency-first</option>
                  <option value="similarity-only">similarity-only</option>
                  <option value="cautious">cautious</option>
                </select>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>vs</span>
                <select className="select mono" style={{ width: 140, padding: '3px 6px', fontSize: 11 }} value={compareRight} onChange={(e) => setCompareRight(e.target.value)}>
                  <option value="recency-first">recency-first</option>
                  <option value="balanced-v2">balanced-v2</option>
                  <option value="similarity-only">similarity-only</option>
                  <option value="cautious">cautious</option>
                </select>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              {[compareLeft, compareRight].map((pid, idx) => {
                const p = policies[pid];
                if (!p) return null;
                return (
                  <div key={pid + idx} className="panel-elevated" style={{ padding: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                      <span className="mono" style={{ fontWeight: 600, color: pid === 'balanced-v2' ? 'var(--accent-mint)' : 'var(--accent-amber)' }}>
                        {pid} ({p.policy_name})
                      </span>
                      <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        {p.current_count} current · {p.disputed_count} disputed · {p.superseded_count} superseded · {p.quarantined_count} quarantined
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {p.final_state.map((st: any) => (
                        <div
                          key={st.id}
                          style={{
                            padding: '6px 9px',
                            borderRadius: 3,
                            background: '#0e1013',
                            border: `1px solid ${statusColor(st.status)}`,
                            opacity: st.status === 'superseded' ? 0.58 : 1,
                            minWidth: 165,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, marginBottom: 2 }}>
                            <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{st.entity_name} · {st.attribute}</span>
                            <span className="mono" style={{ fontSize: 9.5, color: statusColor(st.status), textTransform: 'uppercase' }}>{st.status}</span>
                          </div>
                          <div style={{ fontSize: 12, fontWeight: 600 }}>{st.value}</div>
                          <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>ctx: {st.context}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {subTab === 'eval' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="panel" style={{ padding: 14, display: 'flex', alignItems: 'center', gap: 10 }}>
            <FlaskConical size={16} color="var(--accent-mint)" />
            <span className="mono" style={{ fontSize: 11.5 }}>
              {evalQ.data?.label || 'Running live evaluation suite...'}
            </span>
          </div>

          {evalQ.data && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              {(['dev', 'test'] as const).map((split) => {
                const sp = evalQ.data.splits[split];
                return (
                  <div key={split} className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="mono" style={{ fontWeight: 600, textTransform: 'uppercase' }}>{split} SPLIT ({sp.total_cases} scenarios)</span>
                      <span className="badge badge-mint">accuracy {(sp.decision_accuracy * 100).toFixed(0)}%</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                      <div className="panel-elevated" style={{ padding: 8 }}>
                        <div className="mono" style={{ fontSize: 16, fontWeight: 600 }}>{sp.conflict_precision}</div>
                        <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>conflict prec</div>
                      </div>
                      <div className="panel-elevated" style={{ padding: 8 }}>
                        <div className="mono" style={{ fontSize: 16, fontWeight: 600 }}>{sp.conflict_recall}</div>
                        <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>conflict recall</div>
                      </div>
                      <div className="panel-elevated" style={{ padding: 8 }}>
                        <div className="mono" style={{ fontSize: 16, fontWeight: 600 }}>{(sp.historical_query_accuracy * 100).toFixed(0)}%</div>
                        <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>hist query acc</div>
                      </div>
                      <div className="panel-elevated" style={{ padding: 8 }}>
                        <div className="mono" style={{ fontSize: 16, fontWeight: 600 }}>{sp.avg_latency_ms}ms</div>
                        <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>avg latency</div>
                      </div>
                    </div>

                    <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      stale answer rate: {sp.stale_answer_rate} · correct abstention: {sp.correct_abstention} · false abstention: {sp.false_abstention} · provenance completeness: {sp.provenance_completeness}
                    </div>

                    {sp.confusion_matrix && (
                      <div className="panel-elevated" style={{ padding: 8, overflowX: 'auto' }}>
                        <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginBottom: 4 }}>CONFUSION MATRIX (rows = expected, cols = predicted)</div>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10.5 }} className="mono">
                          <thead>
                            <tr style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-hairline)' }}>
                              <th style={{ textAlign: 'left', padding: '2px 4px' }}>exp \ pred</th>
                              {Object.keys(sp.confusion_matrix).map((col) => (
                                <th key={col} style={{ textAlign: 'center', padding: '2px 4px' }}>{col}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {Object.entries(sp.confusion_matrix).map(([rowKey, cols]: [string, any]) => (
                              <tr key={rowKey}>
                                <td style={{ padding: '2px 4px', color: 'var(--text-secondary)' }}>{rowKey}</td>
                                {Object.keys(sp.confusion_matrix).map((colKey) => (
                                  <td key={colKey} style={{ textAlign: 'center', padding: '2px 4px', color: rowKey === colKey && cols[colKey] > 0 ? 'var(--accent-mint)' : 'var(--text-primary)' }}>
                                    {cols[colKey] ?? 0}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {sp.cases.map((c: any) => (
                        <div key={c.id} className="panel-elevated" style={{ padding: '7px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div>
                            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginRight: 8 }}>{c.id}</span>
                            <span style={{ fontSize: 12 }}>{c.category.replace(/_/g, ' ')}</span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <OutcomeBadge value={c.predicted_category} />
                            {c.matched ? <Check size={12} color="var(--accent-mint)" /> : <X size={12} color="var(--accent-rose)" />}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
