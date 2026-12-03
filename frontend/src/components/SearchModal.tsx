import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Search, X, ShieldAlert, Clock, FileCheck, HelpCircle } from 'lucide-react';
import { api } from '../api';
import { OutcomeBadge } from './Badges';

interface SearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelectClaim: (claimId: string) => void;
}

export const SearchModal: React.FC<SearchModalProps> = ({ open, onClose, onSelectClaim }) => {
  const [query, setQuery] = useState('Where does Asha Rao live?');
  const [validAt, setValidAt] = useState('');
  const [knownAt, setKnownAt] = useState('');
  const [context, setContext] = useState('');
  const [includeQuarantined, setIncludeQuarantined] = useState(false);

  const mutation = useMutation({
    mutationFn: () =>
      api.retrieve({
        query,
        valid_at: validAt || undefined,
        known_at: knownAt || undefined,
        context: context || undefined,
        include_quarantined: includeQuarantined,
      }),
  });

  if (!open) return null;

  const data = mutation.data;

  const presets = [
    'Where does Asha Rao live?',
    'What Python version is used for legacy service?',
    'What is Project Kestrel budget?',
    'What happened to Project Kestrel launch?',
  ];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 7, 9, 0.78)',
        backdropFilter: 'blur(4px)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: 56,
      }}
      onClick={onClose}
    >
      <div
        className="panel"
        style={{ width: 'min(920px, 94vw)', maxHeight: '84vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-hairline)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <Search size={16} color="var(--accent-mint)" />
          <input
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && mutation.mutate()}
            placeholder="Ask a context-aware or temporal question..."
            autoFocus
            style={{ border: 'none', background: 'transparent', fontSize: 14, padding: 0 }}
          />
          <button className="btn btn-primary" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? 'Searching...' : 'Retrieve'}
          </button>
          <button className="btn" onClick={onClose} aria-label="Close search">
            <X size={14} />
          </button>
        </div>

        {/* Filters + Presets */}
        <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border-hairline)', background: '#0e1013', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>VALID AT</span>
            <input className="input mono" type="date" value={validAt} onChange={(e) => setValidAt(e.target.value)} style={{ width: 135, padding: '4px 6px', fontSize: 11 }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>KNOWN AT</span>
            <input className="input mono" type="date" value={knownAt} onChange={(e) => setKnownAt(e.target.value)} style={{ width: 135, padding: '4px 6px', fontSize: 11 }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>CONTEXT</span>
            <input
              className="input mono"
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder="e.g. legacy_service"
              style={{ width: 130, padding: '4px 6px', fontSize: 11 }}
            />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input type="checkbox" checked={includeQuarantined} onChange={(e) => setIncludeQuarantined(e.target.checked)} />
            Show quarantined
          </label>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {presets.map((p) => (
              <button
                key={p}
                className="btn"
                style={{ padding: '3px 8px', fontSize: 11 }}
                onClick={() => {
                  setQuery(p);
                  setTimeout(() => mutation.mutate(), 10);
                }}
              >
                {p}
              </button>
            ))}
          </div>
        </div>

        {/* Results */}
        <div style={{ padding: 16, overflowY: 'auto', flex: 1 }}>
          {!data && (
            <div style={{ color: 'var(--text-muted)', padding: '24px 0', textAlign: 'center' }}>
              Press <span className="mono">Retrieve</span> to inspect intent parsing, provenance-cited answers, and <span className="mono">"Why not?"</span> exclusions.
            </div>
          )}

          {data && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Parsed Intent */}
              <div className="panel-elevated" style={{ padding: '10px 12px', display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>PARSED INTENT</span>
                <span className="mono" style={{ fontSize: 11 }}>entity: <b style={{ color: 'var(--accent-mint)' }}>{data.intent.entity || 'any'}</b></span>
                <span className="mono" style={{ fontSize: 11 }}>attribute: <b style={{ color: 'var(--accent-mint)' }}>{data.intent.attribute || 'any'}</b></span>
                <span className="mono" style={{ fontSize: 11 }}>context: <b style={{ color: 'var(--accent-lavender)' }}>{data.intent.context || 'any'}</b></span>
                <span className="mono" style={{ fontSize: 11 }}>mode: <b>{data.intent.intent_type}</b></span>
                {data.unknown && <span className="badge badge-amber">Unknown / Insufficient evidence</span>}
              </div>

              {/* Grouped Hits */}
              {(['current', 'disputed', 'historical', 'quarantined'] as const).map((group) => {
                const items = data.grouped?.[group] || [];
                if (!items.length) return null;
                return (
                  <div key={group}>
                    <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 6, textTransform: 'uppercase' }}>
                      {group} ({items.length})
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {items.map((item: any) => (
                        <div
                          key={item.claim_id}
                          className="panel-elevated"
                          style={{ padding: 12, cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 12 }}
                          onClick={() => {
                            onSelectClaim(item.claim_id);
                            onClose();
                          }}
                        >
                          <div style={{ flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{item.claim_id}</span>
                              <OutcomeBadge value={item.status} />
                              <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                {item.entity_name} · {item.attribute}
                              </span>
                              <span className="badge badge-muted">ctx: {item.context}</span>
                            </div>
                            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>{item.value}</div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                              <FileCheck size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                              "{item.provenance.evidence_span}" · {item.provenance.source_name} ({item.provenance.trust_tier})
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--accent-mint)' }}>rank {item.rank_score}</div>
                            <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                              <Clock size={10} style={{ verticalAlign: 'middle', marginRight: 3 }} />
                              {item.valid_from || '?'} → {item.valid_to || 'open'}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}

              {/* Why Not Explanations */}
              {data.why_not && data.why_not.length > 0 && (
                <div>
                  <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <HelpCircle size={12} color="var(--accent-amber)" />
                    WHY NOT? — EXCLUDED CANDIDATES ({data.why_not.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {data.why_not.map((w: any) => (
                      <div key={w.claim_id + w.reason_code} className="panel" style={{ padding: '8px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <div>
                          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginRight: 8 }}>{w.claim_id}</span>
                          <span style={{ fontSize: 12 }}>{w.entity_name} · {w.attribute}: <b>{w.value}</b></span>
                          <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{w.explanation}</div>
                        </div>
                        <span className="badge badge-amber">
                          <ShieldAlert size={10} />
                          {w.reason_code}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
