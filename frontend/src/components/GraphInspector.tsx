import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitBranch, ArrowRight, X } from 'lucide-react';
import { api } from '../api';
import type { ClaimVersion, DecisionRecord, TabId } from '../types';
import { OutcomeBadge, relationColor } from './Badges';

interface GraphInspectorProps {
  selectedNodeId: string | null;
  selectedEdge: any | null;
  claimsById?: Record<string, ClaimVersion>;
  onSelectClaim: (claimId: string) => void;
  onNavigate: (tab: TabId) => void;
}

export const GraphInspector: React.FC<GraphInspectorProps> = ({
  selectedNodeId,
  selectedEdge,
  claimsById = {},
  onSelectClaim,
  onNavigate,
}) => {
  const [modalDecisionId, setModalDecisionId] = useState<string | null>(null);

  const detailQ = useQuery({
    queryKey: ['claimDetail', selectedNodeId],
    queryFn: () => api.claimDetail(selectedNodeId!),
    enabled: Boolean(
      selectedNodeId &&
        !selectedNodeId.startsWith('cluster-') &&
        !selectedNodeId.startsWith('hub::') &&
        !selectedNodeId.startsWith('ent-') &&
        !selectedNodeId.startsWith('hdr::') &&
        !selectedNodeId.startsWith('evnode-')
    ),
  });

  const decisionsQ = useQuery({
    queryKey: ['decisions', 50],
    queryFn: () => api.decisions(50),
    enabled: Boolean(modalDecisionId),
  });

  const activeDecision: DecisionRecord | undefined = modalDecisionId
    ? (decisionsQ.data?.decisions || []).find((d) => d.id === modalDecisionId) ||
      (detailQ.data?.decisions || []).find((d: DecisionRecord) => d.id === modalDecisionId)
    : undefined;

  const decisionModal = modalDecisionId && (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 7, 9, 0.78)',
        backdropFilter: 'blur(3px)',
        zIndex: 120,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={() => setModalDecisionId(null)}
    >
      <div
        className="panel"
        style={{ width: 'min(640px, 92vw)', maxHeight: '80vh', padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>{modalDecisionId}</span>
            {activeDecision && <OutcomeBadge value={activeDecision.official_category} />}
            {activeDecision && <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>policy: {activeDecision.policy_id}</span>}
          </div>
          <button className="btn" onClick={() => setModalDecisionId(null)}><X size={13} /></button>
        </div>
        {!activeDecision ? (
          <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>Loading decision record...</div>
        ) : (
          <>
            <div style={{ fontSize: 15, fontWeight: 600 }}>{activeDecision.explanation}</div>
            <div className="panel-elevated" style={{ padding: 10 }}>
              <div className="section-kicker" style={{ marginBottom: 4 }}>INCOMING CLAIM</div>
              <div className="mono" style={{ fontSize: 11.5 }}>
                {activeDecision.incoming_claim.entity_name} · {activeDecision.incoming_claim.attribute} = <b>{activeDecision.incoming_claim.value}</b> (ctx: {activeDecision.incoming_claim.context})
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                evidence: "{activeDecision.incoming_claim.evidence_span}"
              </div>
            </div>
            <div className="panel-elevated" style={{ padding: 10 }}>
              <div className="section-kicker" style={{ marginBottom: 4 }}>RULES FIRED</div>
              {activeDecision.rules_fired.map((r) => (
                <div key={r.rule_id} className="mono" style={{ fontSize: 11, color: r.matched ? 'var(--accent-mint)' : 'var(--text-muted)', marginBottom: 2 }}>
                  [{r.matched ? 'MATCH' : 'PASS'}] {r.rule_id}: {r.summary}
                </div>
              ))}
            </div>
            <div className="panel-elevated" style={{ padding: 10 }}>
              <div className="section-kicker" style={{ marginBottom: 4 }}>STATE DIFF</div>
              {activeDecision.state_diff.map((sd, idx) => (
                <div key={idx} className="mono" style={{ fontSize: 11 }}>
                  • {sd.action}: {sd.summary}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );

  if (selectedEdge) {
    const data = selectedEdge.data || {};
    const relType: string = data.relation_type || 'RELATED';
    const titleMap: Record<string, string> = {
      REPLACED_BY: 'Replaces',
      REFINES: 'Refines',
      CONFLICTS_WITH: 'Conflicts with',
      CORROBORATED_BY: 'Supports',
      DEPENDS_ON: 'Depends on',
      QUARANTINED_BY: 'Quarantined',
      COEXISTS_WITH: 'Coexists with',
    };
    const subtitleMap: Record<string, string> = {
      REPLACED_BY: 'A newer value took over from an older one. The old claim stays in history with a closed end date.',
      REFINES: 'A narrower or more specific value refined the prior claim without contradicting it.',
      CONFLICTS_WITH: 'Two overlapping claims dispute the same slot and remain preserved for human review.',
      CORROBORATED_BY: 'Independent evidence confirms the existing claim without creating a duplicate version.',
      DEPENDS_ON: 'This claim assumed a prior claim value and is flagged when that basis changes.',
      QUARANTINED_BY: 'An unverified or untrusted proposal was quarantined without overwriting history.',
      COEXISTS_WITH: 'Both claims remain true simultaneously in different contexts or intervals.',
    };

    const srcClaim = claimsById[selectedEdge.source];
    const tgtClaim = claimsById[selectedEdge.target];

    return (
      <aside
        style={{
          width: 345,
          borderLeft: '1px solid var(--border-hairline)',
          background: '#0d0f12',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          overflowY: 'auto',
          flexShrink: 0,
        }}
      >
        {decisionModal}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="section-kicker">RELATIONSHIP</span>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>{data.relation_id || selectedEdge.id}</span>
          </div>
          <h2 className="display-font" style={{ margin: '4px 0 6px', fontSize: 22, color: relationColor(relType) }}>
            {titleMap[relType] || relType.replace(/_/g, ' ')}
          </h2>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            {subtitleMap[relType] || data.reason}
          </div>
        </div>

        {/* Connects */}
        <div>
          <div className="section-kicker" style={{ marginBottom: 6 }}>CONNECTS</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              className="panel-elevated"
              style={{ padding: '8px 10px', cursor: 'pointer', borderStyle: 'dashed' }}
              onClick={() => srcClaim && onSelectClaim(srcClaim.id)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  older · {srcClaim?.id || selectedEdge.source}
                </span>
                {srcClaim && <OutcomeBadge value={srcClaim.status} />}
              </div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{srcClaim?.value || selectedEdge.source}</div>
              {srcClaim?.valid_to && (
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>valid to {srcClaim.valid_to}</div>
              )}
            </div>

            <div
              className="panel-elevated"
              style={{ padding: '8px 10px', cursor: 'pointer' }}
              onClick={() => tgtClaim && onSelectClaim(tgtClaim.id)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  newer · {tgtClaim?.id || selectedEdge.target}
                </span>
                {tgtClaim && <OutcomeBadge value={tgtClaim.status} />}
              </div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{tgtClaim?.value || selectedEdge.target}</div>
              {tgtClaim?.valid_from && (
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>valid from {tgtClaim.valid_from}</div>
              )}
            </div>
          </div>
        </div>

        {/* Why It Exists */}
        <div>
          <div className="section-kicker" style={{ marginBottom: 5 }}>WHY IT EXISTS</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>{data.reason}</div>
          <div style={{ display: 'grid', gridTemplateColumns: '85px 1fr', gap: '4px 8px', fontSize: 11 }}>
            <span className="mono" style={{ color: 'var(--text-muted)' }}>created by</span>
            <span className="mono" style={{ color: relationColor(relType) }}>{data.decision_id || 'explicit link'}</span>
            <span className="mono" style={{ color: 'var(--text-muted)' }}>recorded</span>
            <span className="mono">{(data.created_at || '').slice(0, 16).replace('T', ' ')}</span>
          </div>
        </div>

        {data.evidence_quote && (
          <div>
            <div className="section-kicker" style={{ marginBottom: 5 }}>SUPPORTING EVIDENCE</div>
            <div className="panel-elevated" style={{ padding: 10, fontSize: 12.5 }}>
              "{data.evidence_quote}"
            </div>
          </div>
        )}

        <div style={{ marginTop: 'auto' }}>
          <button
            className="btn btn-amber"
            style={{ width: '100%', borderRadius: 2 }}
            onClick={() => {
              if (data.decision_id && data.decision_id.startsWith('D-')) {
                setModalDecisionId(data.decision_id);
              } else {
                onNavigate('challenge');
              }
            }}
          >
            Open decision {data.decision_id || ''} <ArrowRight size={13} />
          </button>
        </div>
      </aside>
    );
  }

  if (!selectedNodeId || !detailQ.data) {
    return (
      <aside
        style={{
          width: 345,
          borderLeft: '1px solid var(--border-hairline)',
          background: '#0d0f12',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          textAlign: 'center',
          color: 'var(--text-muted)',
          flexShrink: 0,
        }}
      >
        <GitBranch size={24} style={{ marginBottom: 10, opacity: 0.5 }} />
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 4 }}>Select a memory node or edge</div>
        <div className="mono" style={{ fontSize: 11 }}>
          Inspect verbatim evidence spans, validity intervals, confidence components, dependencies, and decision history.
        </div>
      </aside>
    );
  }

  const { claim, source, observation, relations, downstream_dependencies, decisions } = detailQ.data;
  const rawText: string = observation?.raw_text || claim.evidence_span || '';
  const span: string = claim.evidence_span || '';
  const spanIdx = span ? rawText.toLowerCase().indexOf(span.toLowerCase()) : -1;
  const refinedFrom = relations.find((r: any) => r.relation_type === 'REFINES' && r.target_claim_id === claim.id);
  const sectionDividerStyle: React.CSSProperties = {
    borderTop: '1px solid rgba(255, 255, 255, 0.14)',
    paddingTop: 12,
  };
  const sectionHeadingStyle: React.CSSProperties = {
    fontSize: 10.5,
    color: '#e6ebf2',
    fontWeight: 600,
    letterSpacing: '0.05em',
  };

  return (
    <aside
      style={{
        width: 345,
        borderLeft: '1px solid var(--border-hairline)',
        background: '#0d0f12',
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 13,
        overflowY: 'auto',
        flexShrink: 0,
      }}
    >
      {decisionModal}
      {/* Header */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="mono" style={sectionHeadingStyle}>MEMORY</span>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
            {claim.id} · v{claim.version}
          </span>
        </div>
        <h2 className="display-font" style={{ margin: '4px 0 6px', fontSize: 20, fontWeight: 600 }}>
          {claim.value}
        </h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <OutcomeBadge value={claim.status} />
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
            {refinedFrom ? `refines ${refinedFrom.source_claim_id}` : claim.is_demo ? 'demo record' : 'live record'}
          </span>
        </div>
      </div>

      {/* Metadata */}
      <div style={{ display: 'grid', gridTemplateColumns: '85px 1fr', gap: '3px 8px', fontSize: 12 }}>
        <span className="mono" style={{ color: 'var(--text-muted)' }}>entity</span>
        <span>{claim.entity_name}</span>
        <span className="mono" style={{ color: 'var(--text-muted)' }}>attribute</span>
        <span className="mono">{claim.attribute}</span>
        <span className="mono" style={{ color: 'var(--text-muted)' }}>context</span>
        <span className="mono">{claim.context}</span>
      </div>

      {/* Original Evidence */}
      <div style={sectionDividerStyle}>
        <div className="mono" style={{ ...sectionHeadingStyle, marginBottom: 5 }}>ORIGINAL EVIDENCE</div>
        <div className="panel-elevated" style={{ padding: 10, fontSize: 12.5 }}>
          {spanIdx >= 0 ? (
            <>
              "{rawText.slice(0, spanIdx)}
              <mark style={{ background: 'rgba(110, 231, 183, 0.22)', color: 'var(--accent-mint)', padding: '0 2px', borderRadius: 2 }}>
                {rawText.slice(spanIdx, spanIdx + span.length)}
              </mark>
              {rawText.slice(spanIdx + span.length)}"
            </>
          ) : (
            `"${rawText}"`
          )}
        </div>
        <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
          {source?.name || claim.source_id} ({source?.trust_tier || '?'}) · obs {claim.observation_id}
        </div>
      </div>

      {/* Time */}
      <div style={sectionDividerStyle}>
        <div className="mono" style={{ ...sectionHeadingStyle, marginBottom: 4 }}>TIME</div>
        <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr', gap: '3px 8px', fontSize: 11.5 }}>
          <span className="mono" style={{ color: 'var(--text-muted)' }}>valid from</span>
          <span className="mono">{claim.valid_from || (claim.valid_time_uncertain ? 'uncertain' : '—')}</span>
          <span className="mono" style={{ color: 'var(--text-muted)' }}>valid to</span>
          <span className="mono">{claim.valid_to || 'open'}</span>
          <span className="mono" style={{ color: 'var(--text-muted)' }}>recorded</span>
          <span className="mono">{claim.recorded_at.slice(0, 16).replace('T', ' ')}</span>
        </div>
      </div>

      {/* Confidence */}
      <div style={sectionDividerStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <span className="mono" style={sectionHeadingStyle}>CONFIDENCE</span>
          <span className="display-font" style={{ fontSize: 16, fontWeight: 600, color: 'var(--accent-mint)' }}>
            {Number(claim.confidence_score || 0.85).toFixed(2)} <span className="mono" style={{ fontSize: 10 }}>({claim.confidence_label})</span>
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {(claim.confidence_components || []).map((comp: any) => {
            const pct = comp.level === 'HIGH' ? '92%' : comp.level === 'MEDIUM' ? '58%' : '26%';
            return (
              <div key={comp.name} style={{ display: 'grid', gridTemplateColumns: '1fr 68px 46px', alignItems: 'center', gap: 8 }}>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {comp.name}: {comp.detail}
                </span>
                <div style={{ height: 4, background: 'var(--border-hairline)', borderRadius: 2, overflow: 'hidden' }}>
                  <div style={{ width: pct, height: '100%', background: comp.level === 'HIGH' ? 'var(--accent-mint)' : comp.level === 'MEDIUM' ? 'var(--accent-amber)' : 'var(--accent-rose)' }} />
                </div>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', textAlign: 'right' }}>{comp.level.toLowerCase()}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Related & Dependencies */}
      {(relations.length > 0 || downstream_dependencies.reachable_claim_ids.length > 0) && (
        <div style={sectionDividerStyle}>
          <div className="mono" style={{ ...sectionHeadingStyle, marginBottom: 5 }}>RELATED</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {relations.slice(0, 4).map((r: any) => {
              const otherId = r.source_claim_id === claim.id ? r.target_claim_id : r.source_claim_id;
              return (
                <div
                  key={r.id}
                  className="panel-elevated mono"
                  style={{ padding: '5px 8px', fontSize: 10.5, cursor: 'pointer', display: 'flex', justifyContent: 'space-between' }}
                  onClick={() => otherId !== claim.id && onSelectClaim(otherId)}
                >
                  <span style={{ color: relationColor(r.relation_type) }}>{r.relation_type.toLowerCase().replace(/_/g, ' ')}</span>
                  <span>{otherId}</span>
                </div>
              );
            })}
            {downstream_dependencies.reachable_claim_ids.map((depId: string) => (
              <div
                key={depId}
                className="panel-elevated mono"
                style={{ padding: '5px 8px', fontSize: 10.5, cursor: 'pointer', display: 'flex', justifyContent: 'space-between', borderColor: 'rgba(122, 162, 247, 0.4)' }}
                onClick={() => onSelectClaim(depId)}
              >
                <span style={{ color: 'var(--accent-blue)' }}>dependent</span>
                <span>{depId}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Decision History */}
      {decisions.length > 0 && (
        <div style={sectionDividerStyle}>
          <div className="mono" style={{ ...sectionHeadingStyle, marginBottom: 5 }}>DECISION HISTORY</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {decisions.slice(0, 4).map((d: any) => (
              <div
                key={d.id}
                style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, cursor: 'pointer' }}
                onClick={() => setModalDecisionId(d.id)}
              >
                <span className="mono" style={{ color: 'var(--text-muted)' }}>{d.id}</span>
                <OutcomeBadge value={d.official_category} />
                <span className="mono" style={{ color: 'var(--text-secondary)', marginLeft: 'auto' }}>{d.created_at.slice(0, 10)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div
        style={{
          marginTop: 'auto',
          border: '1px solid rgba(255, 255, 255, 0.28)',
          borderRadius: 3,
          padding: 8,
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 8,
          background: 'rgba(255, 255, 255, 0.02)',
        }}
      >
        <button
          className="btn btn-primary"
          style={{ borderRadius: 2 }}
          onClick={() => {
            if (decisions[0]?.id) setModalDecisionId(decisions[0].id);
            else onNavigate('challenge');
          }}
        >
          Open decision card
        </button>
        <button
          className="btn"
          style={{ borderRadius: 2, borderColor: 'rgba(255, 255, 255, 0.22)' }}
          onClick={() => onNavigate('timeline')}
        >
          View in time machine
        </button>
      </div>
    </aside>
  );
};
