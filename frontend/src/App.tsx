import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LayoutGrid,
  Share2,
  Terminal,
  SlidersHorizontal,
  AlertTriangle,
  FlaskConical,
  Search,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import { api } from './api';
import type { TabId } from './types';
import { SearchModal } from './components/SearchModal';
import { WorkspaceView } from './screens/WorkspaceView';
import { ExplorerView } from './screens/ExplorerView';
import { ChallengeView } from './screens/ChallengeView';
import { TimelineView } from './screens/TimelineView';
import { ReviewView } from './screens/ReviewView';
import { LabView } from './screens/LabView';

const NAV_ITEMS: { id: TabId; label: string; icon: LucideIcon }[] = [
  { id: 'workspace', label: 'Workspace', icon: LayoutGrid },
  { id: 'explorer', label: 'Explorer', icon: Share2 },
  { id: 'challenge', label: 'Challenge', icon: Terminal },
  { id: 'timeline', label: 'Timeline', icon: SlidersHorizontal },
  { id: 'review', label: 'Review', icon: AlertTriangle },
  { id: 'lab', label: 'Lab', icon: FlaskConical },
];

export const App: React.FC = () => {
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabId>('workspace');
  const [policyId, setPolicyId] = useState<string>('balanced-v2');
  const [searchOpen, setSearchOpen] = useState(false);
  const [challengeText, setChallengeText] = useState<string | undefined>(undefined);
  const [challengeNonce, setChallengeNonce] = useState<number>(0);
  const [focusedClaimId, setFocusedClaimId] = useState<string | null>(null);
  const [focusedReviewId, setFocusedReviewId] = useState<string | null>(null);

  const healthQ = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const resetMut = useMutation({
    mutationFn: api.resetDemo,
    onSuccess: () => {
      qc.invalidateQueries();
    },
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openReviews = healthQ.data?.stats?.open_reviews ?? 0;
  const activeNav = NAV_ITEMS.find((n) => n.id === tab);

  return (
    <div style={{ display: 'flex', width: '100%', height: '100%', background: 'var(--bg-canvas)', overflow: 'hidden' }}>
      {/* Left Navigation Rail */}
      <aside
        style={{
          width: 64,
          borderRight: '1px solid var(--border-hairline)',
          background: '#0d0f12',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          paddingBottom: 12,
          gap: 6,
          flexShrink: 0,
        }}
      >
        {/* Brand Glyph Cell aligned to 48px header */}
        <div
          style={{
            width: '100%',
            height: 48,
            borderBottom: '1px solid var(--border-hairline)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 8,
            cursor: 'pointer',
          }}
          title="DOMAIN EXPANSION"
          onClick={() => setTab('workspace')}
        >
          <svg width="24" height="24" viewBox="0 0 28 28" fill="none">
            <line x1="6" y1="6" x2="14" y2="14" stroke="#6ee7b7" strokeWidth="1.5" />
            <line x1="22" y1="6" x2="14" y2="14" stroke="#a1a8b5" strokeWidth="1.5" />
            <line x1="6" y1="22" x2="14" y2="14" stroke="#a1a8b5" strokeWidth="1.5" />
            <line x1="22" y1="22" x2="14" y2="14" stroke="#e5a95c" strokeWidth="1.5" />
            <circle cx="6" cy="6" r="2.6" fill="#0b0c0e" stroke="#6ee7b7" strokeWidth="1.5" />
            <circle cx="22" cy="6" r="2.6" fill="#0b0c0e" stroke="#eceef2" strokeWidth="1.5" />
            <circle cx="6" cy="22" r="2.6" fill="#0b0c0e" stroke="#eceef2" strokeWidth="1.5" />
            <circle cx="22" cy="22" r="2.6" fill="#0b0c0e" stroke="#e5a95c" strokeWidth="1.5" />
            <circle cx="14" cy="14" r="2.8" fill="#6ee7b7" />
          </svg>
        </div>

        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              style={{
                width: 50,
                padding: '7px 2px',
                borderRadius: 3,
                border: `1px solid ${active ? 'var(--border-strong)' : 'transparent'}`,
                background: active ? 'var(--bg-elevated)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4,
                cursor: 'pointer',
                position: 'relative',
                fontSize: 9.5,
                fontFamily: 'var(--font-sans)',
              }}
            >
              <Icon size={16} />
              <span>{item.label}</span>
              {item.id === 'review' && openReviews > 0 && (
                <span
                  className="mono"
                  style={{
                    position: 'absolute',
                    top: 3,
                    right: 5,
                    background: 'var(--accent-amber)',
                    color: '#161006',
                    fontSize: 9,
                    fontWeight: 700,
                    padding: '0 4px',
                    borderRadius: 2,
                  }}
                >
                  {openReviews}
                </span>
              )}
            </button>
          );
        })}
      </aside>

      {/* Main Column */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%' }}>
        {/* Top Telemetry Bar */}
        <header
          style={{
            height: 48,
            borderBottom: '1px solid var(--border-hairline)',
            background: '#0e1013',
            padding: '0 18px',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span className="display-font" style={{ fontWeight: 700, fontSize: 14.5, letterSpacing: '0.06em' }}>
              DOMAIN EXPANSION
            </span>
            <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              / {activeNav?.label}
            </span>
          </div>

          <button
            className="btn"
            style={{
              marginLeft: 'auto',
              width: 280,
              justifyContent: 'space-between',
              color: 'var(--text-muted)',
              background: 'var(--bg-canvas)',
            }}
            onClick={() => setSearchOpen(true)}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Search size={13} /> Search memories, entities...
            </span>
            <span className="mono" style={{ fontSize: 10 }}>Ctrl K</span>
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: healthQ.isError ? 'var(--accent-rose)' : 'var(--accent-mint)',
              }}
            />
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              {healthQ.isError ? 'offline' : 'engine ready'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>policy:</span>
            <select
              className="select mono"
              value={policyId}
              onChange={(e) => setPolicyId(e.target.value)}
              style={{ width: 132, padding: '3px 6px', fontSize: 11 }}
            >
              <option value="balanced-v2">balanced-v2</option>
              <option value="cautious">cautious</option>
              <option value="recency-first">recency-first</option>
            </select>
          </div>

          <button
            className="btn"
            style={{ padding: '4px 9px', fontSize: 11 }}
            onClick={() => resetMut.mutate()}
            disabled={resetMut.isPending}
            title="Reset database to clean demonstration state"
          >
            <RotateCcw size={12} />
            {resetMut.isPending ? 'Resetting...' : 'Reset Demo'}
          </button>
        </header>

        {/* Active Screen */}
        <main style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {tab === 'workspace' && (
            <WorkspaceView
              onNavigate={setTab}
              onQuickChallenge={(txt) => {
                setChallengeText(txt);
                setChallengeNonce((n) => n + 1);
                setTab('challenge');
              }}
              onInspectReview={(rid) => {
                setFocusedReviewId(rid);
                setTab('review');
              }}
              onInspectClaim={(cid) => {
                setFocusedClaimId(cid);
                setTab('explorer');
              }}
            />
          )}
          {tab === 'explorer' && <ExplorerView initialClaimId={focusedClaimId} onNavigate={setTab} />}
          {tab === 'challenge' && (
            <ChallengeView
              initialText={challengeText}
              autoProcessNonce={challengeNonce}
              policyId={policyId}
              onNavigate={setTab}
            />
          )}
          {tab === 'timeline' && (
            <TimelineView
              onSelectClaim={(cid) => {
                setFocusedClaimId(cid);
                setTab('explorer');
              }}
            />
          )}
          {tab === 'review' && <ReviewView initialReviewId={focusedReviewId} />}
          {tab === 'lab' && (
            <LabView
              onReplayInChallenge={(txt) => {
                setChallengeText(txt);
                setChallengeNonce((n) => n + 1);
                setTab('challenge');
              }}
            />
          )}
        </main>
      </div>

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectClaim={(cid) => {
          setFocusedClaimId(cid);
          setTab('explorer');
        }}
      />
    </div>
  );
};

export default App;
