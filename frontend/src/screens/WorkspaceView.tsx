import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { DecisionRecord, ReviewItem, TabId } from '../types';
import { OutcomeBadge, statusColor } from '../components/Badges';

interface WorkspaceViewProps {
  onNavigate: (tab: TabId) => void;
  onQuickChallenge: (text: string) => void;
  onInspectReview: (reviewId: string) => void;
  onInspectClaim: (claimId: string) => void;
}

function reviewTag(itemType: string): string {
  switch (itemType) {
    case 'dependency_warning':
      return 'DEPENDENCY';
    case 'conflict':
      return 'CONFLICT';
    case 'clarification_question':
      return 'QUESTION';
    case 'uncertain_date':
      return 'UNCERTAIN';
    case 'unknown_attribute':
      return 'ATTRIBUTE';
    case 'quarantined_proposal':
      return 'QUARANTINE';
    default:
      return itemType.replace(/_/g, ' ').toUpperCase();
  }
}

function formatDecisionSummary(d: DecisionRecord): { main: string; meta: string; time: string } {
  const inc = d.incoming_claim;
  const attrLabel = inc.attribute.replace(/_/g, ' ');
  const capAttr = attrLabel.charAt(0).toUpperCase() + attrLabel.slice(1);
  const prevCand = d.candidates?.[0];

  let main = `${inc.entity_name} · ${attrLabel}: ${inc.value}`;
  if ((d.official_category === 'Replace' || d.official_category === 'Modify') && prevCand && prevCand.value !== inc.value) {
    main = `${inc.entity_name} ${attrLabel}: ${prevCand.value} → ${inc.value}`;
  } else if (d.internal_outcome === 'COEXIST') {
    main = `${capAttr}: ${inc.value} (${inc.context})`;
  } else if (d.official_category === 'Reject') {
    main = `"${inc.evidence_span || inc.value}" quarantined`;
  }

  let meta = d.internal_outcome.toLowerCase();
  if (d.affected_dependencies.length > 0) {
    meta = `${d.affected_dependencies.length} dependent${d.affected_dependencies.length === 1 ? '' : 's'} flagged`;
  } else if (d.official_category === 'Modify') {
    meta = '1 new version';
  } else if (d.internal_outcome === 'COEXIST') {
    meta = `context: ${inc.context}`;
  } else if (d.official_category === 'Reject') {
    meta = 'quarantined';
  }

  const time = d.created_at.slice(0, 10) === '2026-12-03' ? d.created_at.slice(11, 16) : d.created_at.slice(5, 10);
  return { main, meta, time };
}

function formatReviewCard(item: ReviewItem, claimsById: Record<string, any>): { title: string; sub: string; ageLabel: string } {
  const firstClaim = item.affected_claim_ids.map((id) => claimsById[id]).find(Boolean);
  if (item.item_type === 'dependency_warning' && firstClaim) {
    return {
      title: `${firstClaim.value}`,
      sub: item.reason,
      ageLabel: item.urgency === 'high' ? 'due soon' : 'flagged',
    };
  }
  if (item.item_type === 'conflict' && item.affected_claim_ids.length >= 2) {
    const a = claimsById[item.affected_claim_ids[0]];
    const b = claimsById[item.affected_claim_ids[1]];
    if (a && b) {
      return {
        title: `${a.entity_name} ${a.attribute.replace(/_/g, ' ')}: ${a.value} or ${b.value}?`,
        sub: item.reason,
        ageLabel: item.created_at.slice(5, 10),
      };
    }
  }
  return {
    title: item.question || item.reason,
    sub: item.question ? item.reason : 'Needs human review',
    ageLabel: item.created_at.slice(5, 10),
  };
}

export const WorkspaceView: React.FC<WorkspaceViewProps> = ({
  onNavigate,
  onQuickChallenge,
  onInspectReview,
  onInspectClaim,
}) => {
  const [quickText, setQuickText] = useState('');
  const [hoveredCluster, setHoveredCluster] = useState<string | null>(null);

  const healthQ = useQuery({ queryKey: ['health'], queryFn: api.health });
  const graphMeshQ = useQuery({ queryKey: ['graph', 'mesh'], queryFn: () => api.graph({ zoom_level: 'mesh' }) });
  const decisionsQ = useQuery({ queryKey: ['decisions'], queryFn: () => api.decisions(8) });
  const reviewsQ = useQuery({ queryKey: ['reviews', 'open'], queryFn: () => api.reviews('open') });

  const stats = healthQ.data?.stats;
  const openReviews = reviewsQ.data?.reviews || [];
  const claimsById = reviewsQ.data?.claims_by_id || {};
  const decisions = decisionsQ.data?.decisions || [];
  const meshNodes = graphMeshQ.data?.nodes || [];
  const meshEdges = graphMeshQ.data?.edges || [];

  const conflictCnt = openReviews.filter((r) => r.item_type === 'conflict').length;
  const depCnt = openReviews.filter((r) => r.item_type === 'dependency_warning').length;
  const otherCnt = Math.max(0, openReviews.length - conflictCnt - depCnt);
  const urgentDecisionCount = conflictCnt + depCnt > 0 ? conflictCnt + depCnt : openReviews.length;

  // Deterministic mesh layout matching the clean asymmetric constellation aesthetic
  const layoutNodes = useMemo(() => {
    const fixedSlots = [
      { cx: 108, cy: 96, r: 52 },
      { cx: 295, cy: 175, r: 74 },
      { cx: 560, cy: 132, r: 64 },
      { cx: 162, cy: 292, r: 56 },
      { cx: 432, cy: 296, r: 58 },
      { cx: 730, cy: 256, r: 56 },
    ];
    return meshNodes.map((node, idx) => {
      const slot = fixedSlots[idx % fixedSlots.length];
      const dots: any[] = node.data.dots || [];
      const points = dots.slice(0, 22).map((d, di) => {
        const golden = 2.3999632;
        const angle = di * golden + idx * 0.9;
        const radius = Math.sqrt((di + 0.6) / Math.max(dots.length, 6)) * (slot.r * 0.78);
        return {
          ...d,
          x: slot.cx + Math.cos(angle) * radius,
          y: slot.cy + Math.sin(angle) * radius,
        };
      });
      return { node, cx: slot.cx, cy: slot.cy, r: slot.r, points };
    });
  }, [meshNodes]);

  // Callout target: prefer cluster with dependency warnings or conflicts
  const calloutTarget = useMemo(() => {
    const targetCluster =
      layoutNodes.find((ln) => (ln.node.data.warning_count || 0) > 0) ||
      layoutNodes.find((ln) => (ln.node.data.conflict_count || 0) > 0);
    if (!targetCluster) return null;
    const targetDot =
      targetCluster.points.find((p) => p.status === 'warning' || p.status === 'disputed') ||
      targetCluster.points[0];
    if (!targetDot) return null;
    const warnCount = targetCluster.node.data.warning_count || 0;
    const text =
      warnCount > 0
        ? `${warnCount} dependent${warnCount === 1 ? '' : 's'} of a replaced date`
        : `${targetCluster.node.data.conflict_count} conflict in ${targetCluster.node.label}`;
    return {
      x: targetDot.x,
      y: targetDot.y,
      boxX: Math.min(625, targetCluster.cx + 95),
      boxY: Math.max(36, targetCluster.cy - 88),
      text,
    };
  }, [layoutNodes]);

  const priorityReviews = useMemo(() => {
    const rank: Record<string, number> = {
      dependency_warning: 0,
      conflict: 1,
      clarification_question: 2,
      uncertain_date: 3,
      unknown_attribute: 4,
      quarantined_proposal: 5,
    };
    return [...openReviews].sort((a, b) => (rank[a.item_type] ?? 9) - (rank[b.item_type] ?? 9));
  }, [openReviews]);

  const extraCount = Math.max(0, openReviews.length - 4);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 355px', height: '100%', overflow: 'hidden' }}>
      {/* Left main workspace */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '18px 22px', overflowY: 'auto', minWidth: 0 }}>
        {/* Clean Hero */}
        <div>
          <h1 className="display-font" style={{ margin: 0, fontSize: 27, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.15 }}>
            {openReviews.length === 0
              ? 'Memory graph is consistent'
              : `${urgentDecisionCount} decision${urgentDecisionCount === 1 ? '' : 's'} need you`}
          </h1>
          <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 5 }}>
            {conflictCnt} open conflict · {depCnt} dependency warning{depCnt === 1 ? '' : 's'} · {otherCnt} other review item{otherCnt === 1 ? '' : 's'}
          </div>
        </div>

        {/* Live Memory Mesh Box */}
        <div
          className="dot-grid"
          style={{
            border: '1px solid var(--border-hairline)',
            borderRadius: 2,
            padding: '12px 14px 8px',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 330,
            flex: 1,
            position: 'relative',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', zIndex: 2 }}>
            <span className="section-kicker">
              MEMORY MESH · live
            </span>
            <button
              onClick={() => onNavigate('explorer')}
              className="mono"
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--accent-mint)',
                fontSize: 11,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              Open explorer →
            </button>
          </div>

          <svg viewBox="0 0 850 385" style={{ width: '100%', flex: 1, minHeight: 280 }}>
            {/* Inter-cluster connecting threads */}
            {meshEdges.map((e) => {
              const s = layoutNodes.find((n) => n.node.id === e.source);
              const t = layoutNodes.find((n) => n.node.id === e.target);
              if (!s || !t) return null;
              return (
                <line
                  key={e.id}
                  x1={s.cx}
                  y1={s.cy}
                  x2={t.cx}
                  y2={t.cy}
                  stroke="rgba(180, 190, 210, 0.24)"
                  strokeWidth={1}
                />
              );
            })}

            {/* Cluster Circles & Intra-cluster Constellations */}
            {layoutNodes.map(({ node, cx, cy, r, points }) => {
              const isHovered = hoveredCluster === node.id;
              return (
                <g
                  key={node.id}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHoveredCluster(node.id)}
                  onMouseLeave={() => setHoveredCluster(null)}
                  onClick={() => onNavigate('explorer')}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={r}
                    fill={isHovered ? 'rgba(110, 231, 183, 0.04)' : 'rgba(13, 15, 18, 0.35)'}
                    stroke={
                      isHovered
                        ? 'rgba(110, 231, 183, 0.6)'
                        : node.data.conflict_count > 0
                        ? 'rgba(229, 107, 122, 0.38)'
                        : 'rgba(255, 255, 255, 0.16)'
                    }
                    strokeWidth={1}
                  />

                  {/* Subtle constellation lines inside cluster */}
                  {points.map((pt, pi) => {
                    const nextPt = points[(pi + 2) % points.length];
                    if (!nextPt || pi >= points.length - 1) return null;
                    return (
                      <line
                        key={`cl-${pt.id}-${pi}`}
                        x1={pt.x}
                        y1={pt.y}
                        x2={nextPt.x}
                        y2={nextPt.y}
                        stroke="rgba(255, 255, 255, 0.1)"
                        strokeWidth={0.8}
                      />
                    );
                  })}

                  {/* Claim dots */}
                  {points.map((pt) => (
                    <circle
                      key={pt.id}
                      cx={pt.x}
                      cy={pt.y}
                      r={pt.status === 'current' ? 3 : pt.status === 'warning' || pt.status === 'disputed' ? 3.3 : 2.3}
                      fill={pt.status === 'current' ? '#6ee7b7' : pt.status === 'superseded' ? '#7b8494' : statusColor(pt.status)}
                      opacity={pt.status === 'superseded' ? 0.55 : 0.95}
                    />
                  ))}

                  <text x={cx} y={cy + r + 17} textAnchor="middle" fill="#eceef2" fontSize="12" fontWeight="500">
                    {node.label}
                  </text>
                  <text x={cx} y={cy + r + 31} textAnchor="middle" fill="#6c7482" fontSize="10" fontFamily="JetBrains Mono">
                    {node.data.claim_count} claims
                  </text>
                </g>
              );
            })}

            {/* Live Callout Leader Annotation */}
            {calloutTarget && (
              <g style={{ cursor: 'pointer' }} onClick={() => onNavigate('explorer')}>
                <line
                  x1={calloutTarget.x}
                  y1={calloutTarget.y}
                  x2={calloutTarget.boxX}
                  y2={calloutTarget.boxY + 11}
                  stroke="#7aa2f7"
                  strokeWidth={1.3}
                  strokeDasharray="4 4"
                />
                <circle cx={calloutTarget.x} cy={calloutTarget.y} r={4.5} fill="none" stroke="#7aa2f7" strokeWidth={1.3} />
                <rect
                  x={calloutTarget.boxX}
                  y={calloutTarget.boxY}
                  width={215}
                  height={22}
                  rx={2}
                  fill="#121417"
                  stroke="#e5a95c"
                  strokeWidth={1}
                />
                <text
                  x={calloutTarget.boxX + 10}
                  y={calloutTarget.boxY + 14.5}
                  fill="#e5a95c"
                  fontSize="10.5"
                  fontFamily="JetBrains Mono"
                >
                  {calloutTarget.text}
                </text>
              </g>
            )}
          </svg>
        </div>

        {/* Recent Decisions Ledger */}
        <div>
          <div className="section-kicker" style={{ marginBottom: 8 }}>
            RECENT DECISIONS
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {decisions.slice(0, 4).map((d) => {
              const firstDiff = d.state_diff?.[0];
              const summary = formatDecisionSummary(d);
              return (
                <div
                  key={d.id}
                  style={{
                    background: '#111317',
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 2,
                    padding: '9px 14px',
                    display: 'grid',
                    gridTemplateColumns: '68px 80px 1fr 140px 54px',
                    alignItems: 'center',
                    gap: 10,
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    if (firstDiff && firstDiff.claim_id !== 'NEW') {
                      onInspectClaim(firstDiff.claim_id);
                    } else {
                      onNavigate('explorer');
                    }
                  }}
                >
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{d.id}</span>
                  <div>
                    <OutcomeBadge value={d.official_category} />
                  </div>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5, color: 'var(--text-primary)' }}>
                    {summary.main}
                  </div>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', textAlign: 'right' }}>
                    {summary.meta}
                  </span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', textAlign: 'right' }}>
                    {summary.time}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Full-height Right Sidebar */}
      <aside
        style={{
          borderLeft: '1px solid var(--border-hairline)',
          background: '#0d0f12',
          padding: '18px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          overflow: 'hidden',
          minHeight: 0,
        }}
      >
        {/* Add a Memory (pinned fixed at top) */}
        <div style={{ flexShrink: 0 }}>
          <div className="section-kicker" style={{ marginBottom: 8 }}>
            ADD A MEMORY
          </div>
          <div style={{ position: 'relative' }}>
            <textarea
              className="textarea"
              rows={3}
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              placeholder="Type or paste something to remember..."
              style={{
                background: '#0a0b0d',
                border: '1px solid var(--border-hairline)',
                borderRadius: 2,
                paddingBottom: 40,
                resize: 'none',
              }}
            />
            <button
              className="btn btn-primary"
              style={{
                position: 'absolute',
                right: 10,
                bottom: 10,
                padding: '6px 14px',
                borderRadius: 2,
                fontSize: 12,
              }}
              onClick={() => onQuickChallenge(quickText.trim() || 'My project deadline is December 22.')}
            >
              Process →
            </button>
          </div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 7 }}>
            Opens Live Challenge so you can watch each stage.
          </div>
        </div>

        {/* Memory Health (pinned below Add a Memory) */}
        <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 14, flexShrink: 0 }}>
          <div className="section-kicker" style={{ marginBottom: 10 }}>
            MEMORY HEALTH
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
            <div>
              <div className="display-font" style={{ fontSize: 25, fontWeight: 500, lineHeight: 1.1 }}>{stats?.claims_total ?? '—'}</div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>claims</div>
            </div>
            <div>
              <div className="display-font" style={{ fontSize: 25, fontWeight: 500, lineHeight: 1.1, color: 'var(--accent-mint)' }}>
                {stats?.current ?? '—'}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>current</div>
            </div>
            <div>
              <div className="display-font" style={{ fontSize: 25, fontWeight: 500, lineHeight: 1.1, color: 'var(--accent-rose)' }}>
                {stats?.disputed ?? '—'}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>disputed</div>
            </div>
            <div>
              <div className="display-font" style={{ fontSize: 25, fontWeight: 500, lineHeight: 1.1, color: 'var(--text-secondary)' }}>
                {stats?.superseded ?? '—'}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>superseded</div>
            </div>
          </div>
        </div>

        {/* Needs Attention (independently scrollable below) */}
        <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 9, flex: 1, minHeight: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
            <span className="section-kicker">
              NEEDS ATTENTION
            </span>
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              {openReviews.length} item{openReviews.length === 1 ? '' : 's'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', minHeight: 0, paddingRight: 2 }}>
            {priorityReviews.slice(0, 4).map((item) => {
              const card = formatReviewCard(item, claimsById);
              return (
                <div
                  key={item.id}
                  style={{
                    background: '#111317',
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 2,
                    padding: '10px 12px',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                  onClick={() => onInspectReview(item.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <OutcomeBadge value={reviewTag(item.item_type)} />
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>{card.ageLabel}</span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 3 }}>
                    {card.title}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {card.sub}
                  </div>
                </div>
              );
            })}

            {openReviews.length === 0 && (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: '8px 0' }}>
                No unresolved items.
              </div>
            )}
          </div>

          <button
            onClick={() => onNavigate('review')}
            className="mono"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--accent-mint)',
              fontSize: 11,
              cursor: 'pointer',
              textAlign: 'left',
              padding: '2px 0',
              flexShrink: 0,
            }}
          >
            {extraCount > 0 ? `+ ${extraCount} more in Review Center →` : 'Open Review Center →'}
          </button>
        </div>
      </aside>
    </div>
  );
};
