import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { api } from '../api';
import { OutcomeBadge } from '../components/Badges';
import type { ClaimVersion, ReviewItem } from '../types';

interface ReviewViewProps {
  initialReviewId?: string | null;
}

const URGENCY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

const ITEM_TAG_META: Record<string, { tag: string; color: string; bg: string; border: string }> = {
  dependency_warning: {
    tag: 'DEPENDENCY',
    color: 'var(--accent-amber)',
    bg: 'rgba(229, 169, 92, 0.10)',
    border: 'rgba(229, 169, 92, 0.45)',
  },
  conflict: {
    tag: 'CONFLICT',
    color: 'var(--accent-rose)',
    bg: 'rgba(229, 107, 122, 0.10)',
    border: 'rgba(229, 107, 122, 0.5)',
  },
  clarification_question: {
    tag: 'QUESTION',
    color: 'var(--accent-sky)',
    bg: 'rgba(122, 162, 247, 0.10)',
    border: 'rgba(122, 162, 247, 0.45)',
  },
  uncertain_date: {
    tag: 'UNCERTAIN',
    color: 'var(--accent-lavender)',
    bg: 'rgba(180, 155, 245, 0.10)',
    border: 'rgba(180, 155, 245, 0.45)',
  },
  unknown_attribute: {
    tag: 'ATTRIBUTE',
    color: '#eceef2',
    bg: 'rgba(236, 238, 242, 0.08)',
    border: 'rgba(236, 238, 242, 0.32)',
  },
  quarantined_proposal: {
    tag: 'QUARANTINE',
    color: 'var(--text-muted)',
    bg: 'rgba(140, 148, 163, 0.08)',
    border: 'rgba(140, 148, 163, 0.32)',
  },
};

const ACTION_COLORS: Record<string, string> = {
  replace: 'var(--accent-amber)',
  modify: 'var(--accent-lavender)',
  coexist: '#eceef2',
  reject: 'var(--accent-rose)',
  confirm_dependent: 'var(--accent-mint)',
  answer_question: 'var(--accent-sky)',
  register_attribute: '#eceef2',
};

function fmtShortDate(iso?: string | null): string {
  if (!iso) return 'uncertain';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function fmtCardTitle(item: ReviewItem, affected: ClaimVersion[]): string {
  const primary = affected[0];
  if (item.item_type === 'conflict' && affected.length >= 2) {
    const entity = primary?.entity_name || 'Conflict';
    const attr = primary?.attribute ? ` ${primary.attribute.replace(/_/g, ' ')}` : '';
    return `${entity}${attr}: ${affected[0].value} vs ${affected[1].value}`;
  }
  if (item.item_type === 'dependency_warning' && primary) {
    return `${primary.entity_name} — ${primary.value}`;
  }
  if (item.item_type === 'uncertain_date' && primary) {
    return `${primary.entity_name} · ${primary.value}`;
  }
  if (item.item_type === 'unknown_attribute' && primary) {
    return `Unknown attribute: "${primary.attribute}"`;
  }
  return item.question || item.reason;
}

function buildWhyNotAutoResolved(
  item: ReviewItem,
  affected: ClaimVersion[],
  sources: Record<string, { id: string; name: string; source_type: string; trust_tier: string }>,
): Array<{ ok: boolean; text: string }> {
  const c1 = affected[0];
  const c2 = affected[1];
  if (item.item_type === 'conflict' && c1 && c2) {
    const s1 = sources[c1.source_id];
    const s2 = sources[c2.source_id];
    const sameTier = s1?.trust_tier && s2?.trust_tier && s1.trust_tier === s2.trust_tier;
    const overlapDate = c2.valid_from ? fmtShortDate(c2.valid_from) : 'same period';
    return [
      { ok: true, text: `Same entity and attribute (${c1.entity_name} · ${c1.attribute}), single-value slot` },
      { ok: true, text: `Time ranges overlap from ${overlapDate} in context '${c1.context}'` },
      { ok: false, text: 'Neither statement contains an explicit replacement cue' },
      {
        ok: false,
        text: sameTier
          ? `Equal source trust tier (${s1?.trust_tier}) between ${s1?.name || c1.source_id} and ${s2?.name || c2.source_id}`
          : item.reason,
      },
    ];
  }
  if (item.item_type === 'dependency_warning') {
    const dep = affected[0];
    const prev = affected[1];
    const next = affected[2];
    return [
      {
        ok: true,
        text: prev && next
          ? `Upstream claim updated: '${prev.value}' → '${next.value}'`
          : 'Upstream basis claim was updated or superseded',
      },
      { ok: true, text: `Dependent claim ${dep?.id || ''} relies on it via a DEPENDS_ON edge` },
      { ok: false, text: 'Dependent commitments are flagged rather than overwritten automatically' },
    ];
  }
  if (item.item_type === 'clarification_question') {
    return [
      { ok: true, text: c1 ? `Statement parsed for candidate value '${c1.value}'` : 'Statement candidate parsed' },
      { ok: false, text: item.reason },
      { ok: false, text: 'Disambiguation requires explicit confirmation to avoid entity-merge errors' },
    ];
  }
  if (item.item_type === 'uncertain_date') {
    return [
      { ok: true, text: c1 ? `Claim ${c1.id} recorded with exact verbatim evidence span` : 'Claim recorded with evidence' },
      { ok: false, text: item.reason },
      { ok: false, text: 'Temporal parser preserves uncertainty instead of inventing a calendar day' },
    ];
  }
  if (item.item_type === 'unknown_attribute') {
    return [
      { ok: true, text: c1 ? `Extracted attribute '${c1.attribute}' with value '${c1.value}'` : 'Extracted attribute candidate' },
      { ok: false, text: 'Attribute is not yet registered in the active schema vocabulary' },
    ];
  }
  return [
    { ok: true, text: c1 ? `Proposal ${c1.id} captured and preserved in audit history` : 'Proposal captured for audit' },
    { ok: false, text: item.reason },
  ];
}

export const ReviewView: React.FC<ReviewViewProps> = ({ initialReviewId }) => {
  const qc = useQueryClient();
  const [queueFilter, setQueueFilter] = useState<string>('all');
  const [selectedId, setSelectedId] = useState<string | null>(initialReviewId || null);
  const [selectedAuditClaimId, setSelectedAuditClaimId] = useState<string | null>(null);
  const [resolveAction, setResolveAction] = useState<string>('replace');
  const [winningClaimId, setWinningClaimId] = useState<string>('');
  const [mergedValue, setMergedValue] = useState<string>('');
  const [newContext, setNewContext] = useState<string>('');
  const [answerText, setAnswerText] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [resolveError, setResolveError] = useState<string | null>(null);
  const answerInputRef = useRef<HTMLInputElement | null>(null);

  const reviewsQ = useQuery({ queryKey: ['reviews', 'all'], queryFn: () => api.reviews() });
  const reviews = reviewsQ.data?.reviews || [];
  const claimsById = reviewsQ.data?.claims_by_id || {};
  const sources = reviewsQ.data?.sources || {};

  const openReviews = useMemo(
    () =>
      reviews
        .filter((r) => r.status === 'open')
        .sort((a, b) => {
          const uDiff = (URGENCY_RANK[a.urgency] ?? 9) - (URGENCY_RANK[b.urgency] ?? 9);
          if (uDiff !== 0) return uDiff;
          if (a.item_type === 'conflict' && b.item_type !== 'conflict') return -1;
          if (b.item_type === 'conflict' && a.item_type !== 'conflict') return 1;
          return (b.created_at || '').localeCompare(a.created_at || '');
        }),
    [reviews],
  );

  // "All open" excludes quarantined proposals per audit policy; Quarantine queue shows quarantined items + rejected/quarantined audit claims.
  const openAttentionReviews = useMemo(
    () => openReviews.filter((r) => r.item_type !== 'quarantined_proposal'),
    [openReviews],
  );

  const quarantinedAuditClaims = useMemo(() => {
    const referencedInOpenQuarantine = new Set(
      openReviews
        .filter((r) => r.item_type === 'quarantined_proposal')
        .flatMap((r) => r.affected_claim_ids),
    );
    return Object.values(claimsById).filter(
      (c) => c.status === 'quarantined' && !referencedInOpenQuarantine.has(c.id),
    );
  }, [claimsById, openReviews]);

  const quarantineCount =
    openReviews.filter((r) => r.item_type === 'quarantined_proposal').length + quarantinedAuditClaims.length;

  const filtered = useMemo(() => {
    if (queueFilter === 'all') return openAttentionReviews;
    if (queueFilter === 'quarantined_proposal') {
      return openReviews.filter((r) => r.item_type === 'quarantined_proposal');
    }
    return openAttentionReviews.filter((r) => r.item_type === queueFilter);
  }, [openAttentionReviews, openReviews, queueFilter]);

  useEffect(() => {
    if (initialReviewId) {
      const target = reviews.find((r) => r.id === initialReviewId);
      if (target?.item_type === 'quarantined_proposal') {
        setQueueFilter('quarantined_proposal');
      }
      setSelectedId(initialReviewId);
      setSelectedAuditClaimId(null);
    } else if ((!selectedId || !filtered.some((f) => f.id === selectedId)) && filtered.length > 0) {
      setSelectedId(filtered[0].id);
      setSelectedAuditClaimId(null);
    } else if (filtered.length === 0 && queueFilter === 'quarantined_proposal' && quarantinedAuditClaims.length > 0) {
      setSelectedId(null);
      setSelectedAuditClaimId(quarantinedAuditClaims[0].id);
    }
  }, [initialReviewId, filtered, selectedId, queueFilter, quarantinedAuditClaims, reviews]);

  const selected = filtered.find((r) => r.id === selectedId) || filtered[0] || null;
  const selectedAuditClaim =
    !selected && queueFilter === 'quarantined_proposal'
      ? quarantinedAuditClaims.find((c) => c.id === selectedAuditClaimId) || quarantinedAuditClaims[0] || null
      : null;

  useEffect(() => {
    if (!selected) return;
    setResolveError(null);
    if (selected.item_type === 'dependency_warning') {
      setResolveAction('confirm_dependent');
    } else if (selected.item_type === 'clarification_question' || selected.item_type === 'uncertain_date') {
      setResolveAction('answer_question');
    } else if (selected.item_type === 'unknown_attribute') {
      setResolveAction('register_attribute');
    } else {
      setResolveAction('replace');
    }
    if (selected.affected_claim_ids.length > 0) {
      setWinningClaimId(selected.affected_claim_ids[selected.affected_claim_ids.length - 1]);
    } else {
      setWinningClaimId('');
    }
  }, [selected?.id]);

  const resolveMut = useMutation({
    mutationFn: (overrideAction?: string) => {
      const actionToSend = overrideAction || resolveAction;
      return api.resolveReview(selected!.id, {
        action: actionToSend,
        winning_claim_id: winningClaimId || undefined,
        merged_value: mergedValue || undefined,
        new_context: newContext || undefined,
        answer_text: answerText || undefined,
        note,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reviews'] });
      qc.invalidateQueries({ queryKey: ['health'] });
      qc.invalidateQueries({ queryKey: ['claims'] });
      qc.invalidateQueries({ queryKey: ['graph'] });
      qc.invalidateQueries({ queryKey: ['timeline'] });
      setNote('');
      setMergedValue('');
      setNewContext('');
      setAnswerText('');
      setResolveError(null);
    },
    onError: (err) => {
      setResolveError(err instanceof Error ? err.message : 'Failed to apply resolution');
    },
  });

  const queues = [
    { id: 'all', label: 'All open', count: openAttentionReviews.length, color: '#eceef2' },
    { id: 'conflict', label: 'Unresolved conflicts', count: openAttentionReviews.filter((r) => r.item_type === 'conflict').length, color: '#e56b7a' },
    { id: 'dependency_warning', label: 'Dependency warnings', count: openAttentionReviews.filter((r) => r.item_type === 'dependency_warning').length, color: '#e5a95c' },
    { id: 'uncertain_date', label: 'Uncertain claims', count: openAttentionReviews.filter((r) => r.item_type === 'uncertain_date').length, color: '#b49bf5' },
    { id: 'clarification_question', label: 'Questions to answer', count: openAttentionReviews.filter((r) => r.item_type === 'clarification_question').length, color: '#7aa2f7' },
    { id: 'unknown_attribute', label: 'Unknown attributes', count: openAttentionReviews.filter((r) => r.item_type === 'unknown_attribute').length, color: '#eceef2' },
    { id: 'quarantined_proposal', label: 'Quarantine / rejected', count: quarantineCount, color: '#6c7482' },
  ];

  const affectedClaims = (selected?.affected_claim_ids || []).map((id) => claimsById[id]).filter(Boolean);
  const selectedTagMeta = selected
    ? ITEM_TAG_META[selected.item_type] || ITEM_TAG_META.conflict
    : ITEM_TAG_META.quarantined_proposal;

  const whyNotRows = useMemo(
    () => (selected ? buildWhyNotAutoResolved(selected, affectedClaims, sources) : []),
    [selected, affectedClaims, sources],
  );

  const actionOptions = useMemo(() => {
    if (!selected) return [];
    const c1 = affectedClaims[0];
    const c2 = affectedClaims[1];
    const winner = affectedClaims.find((c) => c.id === winningClaimId) || c2 || c1;
    const loser = affectedClaims.find((c) => c.id !== winner?.id);

    const replaceOpt = {
      id: 'replace',
      label: 'Replace',
      desc:
        winner && loser
          ? `${winner.value} takes over; ${loser.value} is closed${winner.valid_from ? ` on ${fmtShortDate(winner.valid_from).slice(0, 6)}` : ''}`
          : `Accept ${winner?.id || 'selected'} as current; supersede priors`,
    };
    const modifyOpt = {
      id: 'modify',
      label: 'Modify',
      desc:
        c1 && c2
          ? `Merge priors (${c1.value} + ${c2.value}) into a refined current version`
          : 'Synthesize a new refined current version and preserve priors in history',
    };
    const coexistOpt = {
      id: 'coexist',
      label: 'Coexist',
      desc: 'Both hold in different contexts; name them',
    };
    const rejectOpt = {
      id: 'reject',
      label: 'Reject',
      desc: c2 ? `Quarantine the newer claim (${c2.id})` : 'Quarantine the candidate proposal',
    };
    const confirmDepOpt = {
      id: 'confirm_dependent',
      label: 'Confirm dependent',
      desc: `${c1?.id || 'Dependent claim'} still holds after upstream change; clear warning`,
    };
    const answerOpt = {
      id: 'answer_question',
      label: 'Answer clarification',
      desc: 'Record an explicit human answer or date without guessing',
    };
    const regAttrOpt = {
      id: 'register_attribute',
      label: 'Register attribute',
      desc: `Add '${c1?.attribute || 'attribute'}' to vocabulary and accept ${c1?.id || 'claim'}`,
    };

    if (selected.item_type === 'dependency_warning') {
      return [confirmDepOpt, modifyOpt, replaceOpt, rejectOpt];
    }
    if (selected.item_type === 'clarification_question' || selected.item_type === 'uncertain_date') {
      return [answerOpt, modifyOpt, replaceOpt, rejectOpt];
    }
    if (selected.item_type === 'unknown_attribute') {
      return [regAttrOpt, modifyOpt, answerOpt, rejectOpt];
    }
    return [replaceOpt, modifyOpt, coexistOpt, rejectOpt];
  }, [selected, affectedClaims, winningClaimId]);

  const impactPreview = useMemo(() => {
    if (!selected) return '';
    const c1 = affectedClaims[0];
    const c2 = affectedClaims[1];
    const winner = affectedClaims.find((c) => c.id === winningClaimId) || c2 || c1;
    const losers = affectedClaims.filter((c) => c.id !== winner?.id).map((c) => c.id);

    switch (resolveAction) {
      case 'replace':
        return `${winner?.id || 'Selected claim'} becomes current · ${losers.length ? losers.join(', ') : 'prior'} superseded`;
      case 'modify':
        return `New refined version (${mergedValue || 'pending value'}) becomes current · priors preserved in history`;
      case 'coexist':
        return `Both ${c1?.id || 'claim A'} and ${c2?.id || 'claim B'} remain current under distinct contexts (${newContext || 'name context'})`;
      case 'reject':
        return `${(c2 || c1)?.id || 'Newer proposal'} quarantined for audit · prior truth remains intact`;
      case 'confirm_dependent':
        return `${c1?.id || 'Dependent claim'} confirmed as current · warning status cleared`;
      case 'answer_question':
        return `Records explicit answer (${answerText || 'pending answer'}) as REVIEW_RESOLVED audit event`;
      case 'register_attribute':
        return `Registers '${c1?.attribute || 'attribute'}' and activates ${c1?.id || 'claim'} as current`;
      default:
        return 'Applies deterministic audit event without deleting history';
    }
  }, [selected, affectedClaims, winningClaimId, resolveAction, mergedValue, newContext, answerText]);

  const handleLeaveOpen = () => {
    if (filtered.length <= 1 || !selected) return;
    const idx = filtered.findIndex((r) => r.id === selected.id);
    const nextItem = filtered[(idx + 1) % filtered.length];
    setSelectedId(nextItem.id);
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '220px 330px 1fr', gap: 14, padding: 18, height: '100%', overflow: 'hidden' }}>
      {/* Left Queues */}
      <div className="panel" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 6, letterSpacing: '0.06em' }}>
          QUEUES
        </div>
        {queues.map((q) => (
          <button
            key={q.id}
            className="btn"
            style={{
              justifyContent: 'space-between',
              background: queueFilter === q.id ? 'var(--bg-hover)' : 'transparent',
              borderColor: queueFilter === q.id ? 'var(--border-strong)' : 'transparent',
              padding: '7px 10px',
            }}
            onClick={() => {
              setQueueFilter(q.id);
              setSelectedAuditClaimId(null);
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: q.color, flexShrink: 0 }} />
              {q.label}
            </span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{q.count}</span>
          </button>
        ))}
        <div className="mono" style={{ marginTop: 14, fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.45, borderTop: '1px solid var(--border-hairline)', paddingTop: 10 }}>
          Quarantine is kept for audit and not counted in "All open".
        </div>
        <div className="mono" style={{ marginTop: 'auto', fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.4 }}>
          Every resolution writes an immutable REVIEW_RESOLVED event.
        </div>
      </div>

      {/* Middle Queue Items */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', paddingRight: 2 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 2 }}>
          <div>
            <h2 className="display-font" style={{ margin: 0, fontSize: 21, lineHeight: 1.1 }}>
              {queueFilter === 'quarantined_proposal' ? 'Quarantine audit' : 'Needs attention'}
            </h2>
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>
              sorted by urgency
            </div>
          </div>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>
            {queueFilter === 'quarantined_proposal'
              ? `${quarantineCount} in audit`
              : `${filtered.length} open`}
          </span>
        </div>

        {filtered.map((item) => {
          const itemClaims = item.affected_claim_ids.map((id) => claimsById[id]).filter(Boolean);
          const meta = ITEM_TAG_META[item.item_type] || ITEM_TAG_META.conflict;
          const isSelected = selected?.id === item.id;
          return (
            <div
              key={item.id}
              className="panel"
              style={{
                padding: '11px 12px',
                cursor: 'pointer',
                borderColor: isSelected ? meta.border : 'var(--border-hairline)',
                background: isSelected ? 'var(--bg-elevated)' : 'var(--bg-surface)',
              }}
              onClick={() => {
                setSelectedId(item.id);
                setSelectedAuditClaimId(null);
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span
                  className="mono"
                  style={{
                    fontSize: 9.5,
                    fontWeight: 600,
                    letterSpacing: '0.06em',
                    padding: '1px 6px',
                    borderRadius: 3,
                    color: meta.color,
                    background: meta.bg,
                    border: `1px solid ${meta.border}`,
                  }}
                >
                  {meta.tag}
                </span>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  {item.urgency} · {item.created_at.slice(5, 10)}
                </span>
              </div>
              <div style={{ fontWeight: 600, fontSize: 13.5, lineHeight: 1.3, marginBottom: 4 }}>
                {fmtCardTitle(item, itemClaims)}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                {item.reason}
              </div>
            </div>
          );
        })}

        {queueFilter === 'quarantined_proposal' &&
          quarantinedAuditClaims.map((claim) => {
            const isSelected = selectedAuditClaim?.id === claim.id;
            return (
              <div
                key={claim.id}
                className="panel"
                style={{
                  padding: '11px 12px',
                  cursor: 'pointer',
                  borderColor: isSelected ? 'var(--border-strong)' : 'var(--border-hairline)',
                  background: isSelected ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                }}
                onClick={() => {
                  setSelectedId(null);
                  setSelectedAuditClaimId(claim.id);
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <OutcomeBadge value={claim.status} />
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {claim.id} · {claim.recorded_at.slice(5, 10)}
                  </span>
                </div>
                <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 3 }}>
                  {claim.entity_name} · {claim.value}
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                  "{claim.evidence_span}"
                </div>
              </div>
            );
          })}

        {filtered.length === 0 && (queueFilter !== 'quarantined_proposal' || quarantinedAuditClaims.length === 0) && (
          <div className="panel" style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
            <CheckCircle2 size={22} color="var(--accent-mint)" style={{ marginBottom: 8 }} />
            <div>Queue is clear.</div>
          </div>
        )}
      </div>

      {/* Right Resolution Workbench */}
      <div className="panel" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14, overflowY: 'auto' }}>
        {!selected && !selectedAuditClaim ? (
          <div style={{ color: 'var(--text-muted)', margin: 'auto' }}>Select a review item to resolve.</div>
        ) : !selected && selectedAuditClaim ? (
          <>
            <div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                <OutcomeBadge value={selectedAuditClaim.status} />
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {selectedAuditClaim.id} · {selectedAuditClaim.entity_name} · {selectedAuditClaim.attribute}
                </span>
              </div>
              <h2 className="display-font" style={{ margin: 0, fontSize: 22 }}>
                Quarantined / rejected audit record
              </h2>
            </div>
            <div className="panel-elevated" style={{ padding: 14 }}>
              <div className="display-font" style={{ fontSize: 22, fontWeight: 600, marginBottom: 6 }}>
                {selectedAuditClaim.value}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontStyle: 'italic', marginBottom: 12 }}>
                "{selectedAuditClaim.evidence_span}"
              </div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', display: 'grid', gridTemplateColumns: '84px 1fr', rowGap: 4 }}>
                <span>source</span>
                <span style={{ color: 'var(--text-secondary)' }}>{sources[selectedAuditClaim.source_id]?.name || selectedAuditClaim.source_id}</span>
                <span>tier</span>
                <span style={{ color: 'var(--text-secondary)' }}>{sources[selectedAuditClaim.source_id]?.trust_tier || '?'}</span>
                <span>recorded</span>
                <span style={{ color: 'var(--text-secondary)' }}>{fmtShortDate(selectedAuditClaim.recorded_at)}</span>
                <span>status</span>
                <span style={{ color: 'var(--accent-rose)' }}>{selectedAuditClaim.status} (kept for audit)</span>
              </div>
            </div>
          </>
        ) : (
          selected && (
            <>
              {/* Header */}
              <div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      letterSpacing: '0.06em',
                      padding: '2px 7px',
                      borderRadius: 3,
                      color: selectedTagMeta.color,
                      background: selectedTagMeta.bg,
                      border: `1px solid ${selectedTagMeta.border}`,
                    }}
                  >
                    {selectedTagMeta.tag}
                  </span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {selected.id}
                    {affectedClaims[0] ? ` · ${affectedClaims[0].entity_name} · ${affectedClaims[0].attribute}` : ''}
                    {selected.decision_id ? ` · ${selected.decision_id}` : ''}
                  </span>
                </div>
                <h2 className="display-font" style={{ margin: 0, fontSize: 22, lineHeight: 1.2 }}>
                  {selected.question || selected.reason}
                </h2>
              </div>

              {/* Competing or Affected Claims Side-by-Side */}
              {affectedClaims.length > 0 && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${Math.min(affectedClaims.length, 2)}, minmax(0, 1fr))`,
                    gap: 10,
                    position: 'relative',
                  }}
                >
                  {affectedClaims.map((c) => {
                    const src = sources[c.source_id];
                    const isWinner = winningClaimId === c.id;
                    return (
                      <div
                        key={c.id}
                        className="panel-elevated"
                        style={{
                          padding: '12px 14px',
                          borderColor: isWinner ? 'var(--accent-amber)' : selectedTagMeta.border,
                          cursor: 'pointer',
                          transition: 'border-color 120ms ease',
                        }}
                        onClick={() => setWinningClaimId(c.id)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{c.id}</span>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            {isWinner && affectedClaims.length > 1 && (
                              <span className="mono" style={{ fontSize: 9.5, color: 'var(--accent-amber)' }}>
                                SELECTED
                              </span>
                            )}
                            <OutcomeBadge value={c.status} />
                          </div>
                        </div>
                        <div className="display-font" style={{ fontSize: 22, fontWeight: 600, marginBottom: 4 }}>
                          {c.value}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12, lineHeight: 1.35 }}>
                          "{c.evidence_span}"
                        </div>
                        <div
                          className="mono"
                          style={{
                            fontSize: 10.5,
                            color: 'var(--text-muted)',
                            display: 'grid',
                            gridTemplateColumns: '74px 1fr',
                            rowGap: 2,
                          }}
                        >
                          <span>source</span>
                          <span style={{ color: 'var(--text-secondary)' }}>{src?.name || c.source_id}</span>
                          <span>tier</span>
                          <span style={{ color: 'var(--text-secondary)' }}>{src?.trust_tier || '?'}</span>
                          <span>recorded</span>
                          <span style={{ color: 'var(--text-secondary)' }}>{fmtShortDate(c.recorded_at)}</span>
                          <span>valid from</span>
                          <span style={{ color: 'var(--text-secondary)' }}>{fmtShortDate(c.valid_from)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* WHY IT WAS NOT AUTO-RESOLVED checklist */}
              <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 10 }}>
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 8, letterSpacing: '0.06em' }}>
                  WHY IT WAS NOT AUTO-RESOLVED
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {whyNotRows.map((row, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12.5 }}>
                      <span
                        className="mono"
                        style={{
                          fontWeight: 700,
                          color: row.ok ? 'var(--accent-mint)' : 'var(--accent-rose)',
                          width: 14,
                          flexShrink: 0,
                        }}
                      >
                        {row.ok ? '✓' : '✗'}
                      </span>
                      <span style={{ color: 'var(--text-secondary)' }}>{row.text}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* RESOLVE AS */}
              <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 10 }}>
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 8, letterSpacing: '0.06em' }}>
                  RESOLVE AS
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {actionOptions.map((opt) => {
                    const active = resolveAction === opt.id;
                    const color = ACTION_COLORS[opt.id] || 'var(--accent-mint)';
                    return (
                      <label
                        key={opt.id}
                        className="panel-elevated"
                        style={{
                          padding: '9px 12px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          cursor: 'pointer',
                          borderColor: active ? color : 'var(--border-hairline)',
                          background: active ? 'var(--bg-hover)' : 'var(--bg-elevated)',
                        }}
                      >
                        <input
                          type="radio"
                          name="resolveAction"
                          checked={active}
                          onChange={() => setResolveAction(opt.id)}
                          style={{ accentColor: color }}
                        />
                        <span style={{ fontWeight: 600, fontSize: 12.5, minWidth: 126, color: active ? color : 'var(--text-primary)' }}>
                          {opt.label}
                        </span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                          {opt.desc}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Conditional inputs */}
              {resolveAction === 'modify' && (
                <input
                  className="input"
                  value={mergedValue}
                  onChange={(e) => setMergedValue(e.target.value)}
                  placeholder="Merged / refined value (e.g., ₹4.0L base + ₹1.5L contingency)"
                />
              )}
              {resolveAction === 'coexist' && (
                <input
                  className="input mono"
                  value={newContext}
                  onChange={(e) => setNewContext(e.target.value)}
                  placeholder="Name the distinct context (e.g., phase_2_budget)"
                />
              )}
              {resolveAction === 'answer_question' && (
                <input
                  ref={answerInputRef}
                  className="input"
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  placeholder="Enter explicit answer or date (e.g., Priya Nair approved it, or 2026-03-01)"
                />
              )}
              <input
                className="input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional audit note..."
              />

              {/* IF YOU CHOOSE preview */}
              <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 10 }}>
                <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 4, letterSpacing: '0.06em' }}>
                  IF YOU CHOOSE {resolveAction.toUpperCase().replace('_', ' ')}
                </div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  {impactPreview}
                </div>
              </div>

              {resolveError && (
                <div className="mono" style={{ fontSize: 11, color: 'var(--accent-rose)' }}>
                  {resolveError}
                </div>
              )}

              {/* Bottom Actions */}
              <div style={{ marginTop: 'auto', display: 'flex', gap: 8, alignItems: 'center', paddingTop: 4 }}>
                <button className="btn btn-primary" onClick={() => resolveMut.mutate(undefined)} disabled={resolveMut.isPending}>
                  {resolveMut.isPending ? 'Applying...' : 'Apply resolution'}
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    if (resolveAction !== 'answer_question') {
                      setResolveAction('answer_question');
                      setTimeout(() => answerInputRef.current?.focus(), 20);
                    } else if (answerText.trim()) {
                      resolveMut.mutate('answer_question');
                    } else {
                      answerInputRef.current?.focus();
                    }
                  }}
                  disabled={resolveMut.isPending}
                >
                  Ask the user
                </button>
                <button className="btn" onClick={handleLeaveOpen} disabled={filtered.length <= 1 || resolveMut.isPending}>
                  Leave open
                </button>
                <button
                  className="btn"
                  style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}
                  onClick={() => resolveMut.mutate('dismiss')}
                  disabled={resolveMut.isPending}
                >
                  Dismiss
                </button>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
};
