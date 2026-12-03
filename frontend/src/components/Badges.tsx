import React from 'react';

export function categoryBadgeClass(catOrOutcome: string): string {
  const v = catOrOutcome.toUpperCase();
  if (v === 'REPLACE' || v === 'SUPERSEDE' || v === 'CORRECT' || v === 'WARNING' || v === 'DEPENDENCY' || v === 'DEPENDENCY WARNING')
    return 'badge badge-amber';
  if (v === 'MODIFY' || v === 'REFINE' || v === 'UNCERTAIN' || v === 'UNCERTAIN DATE')
    return 'badge badge-lavender';
  if (v === 'COEXIST') return 'badge badge-muted';
  if (v === 'ADD' || v === 'CORROBORATE' || v === 'CURRENT') return 'badge badge-mint';
  if (v === 'REJECT' || v === 'QUARANTINE' || v === 'QUARANTINED' || v === 'CONFLICT' || v === 'DISPUTED')
    return 'badge badge-rose';
  if (v === 'REVIEW' || v === 'NEEDS_REVIEW' || v === 'QUESTION' || v === 'CLARIFICATION QUESTION')
    return 'badge badge-blue';
  return 'badge badge-muted';
}

export function statusColor(status: string): string {
  switch (status) {
    case 'current':
      return '#6ee7b7';
    case 'disputed':
      return '#e56b7a';
    case 'warning':
      return '#e5a95c';
    case 'quarantined':
      return '#e56b7a';
    case 'superseded':
    case 'historical':
      return '#6c7482';
    default:
      return '#a1a8b5';
  }
}

export function relationColor(rel: string): string {
  switch (rel) {
    case 'REPLACED_BY':
      return '#e5a95c';
    case 'REFINES':
      return '#b49bf5';
    case 'CONFLICTS_WITH':
      return '#e56b7a';
    case 'CORROBORATED_BY':
    case 'SUPPORTED_BY':
      return '#a3e635';
    case 'DEPENDS_ON':
      return '#7aa2f7';
    case 'QUARANTINED_BY':
      return '#e56b7a';
    default:
      return '#6c7482';
  }
}

export const OutcomeBadge: React.FC<{ value: string }> = ({ value }) => (
  <span className={categoryBadgeClass(value)}>{value}</span>
);
