import React, { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { scaleTime } from 'd3-scale';
import { api } from '../api';

function formatHumanDate(iso: string): string {
  if (!iso) return 'now';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function packLaneRows(segs: any[]): { row: number; seg: any }[] {
  // Pack segments into non-overlapping horizontal rows when contexts or disputed claims overlap
  const sorted = [...segs].sort((a, b) => (a.valid_from || '').localeCompare(b.valid_from || ''));
  const rowEnds: string[] = [];
  const placed: { row: number; seg: any }[] = [];

  for (const seg of sorted) {
    const start = seg.valid_from || '2026-06-01';
    const end = seg.valid_to || '2027-01-12';
    let assigned = -1;
    for (let r = 0; r < rowEnds.length; r++) {
      if (rowEnds[r] <= start) {
        assigned = r;
        rowEnds[r] = end;
        break;
      }
    }
    if (assigned === -1) {
      assigned = rowEnds.length;
      rowEnds.push(end);
    }
    placed.push({ row: assigned, seg });
  }
  return placed;
}

export const TimelineView: React.FC<{ onSelectClaim: (id: string) => void }> = ({ onSelectClaim }) => {
  const [validAt, setValidAt] = useState('2026-11-20');
  const [knownAt, setKnownAt] = useState('2026-12-01');
  const [focusLane, setFocusLane] = useState('Asha Rao::residence');
  const [rangeMode, setRangeMode] = useState<'2026' | 'all'>('2026');
  const [showAllLanes, setShowAllLanes] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const tlQ = useQuery({
    queryKey: ['timeline', validAt, knownAt],
    queryFn: () =>
      api.timeline({
        valid_at: validAt,
        known_at: knownAt || undefined,
        diff_from: '2026-09-02',
        diff_to: knownAt || '2026-12-03',
      }),
  });

  const data = tlQ.data;
  const allLanes: any[] = data?.lanes || [];
  const lanes = showAllLanes ? allLanes : allLanes.slice(0, 4);

  const { xScale, ticks, validCursorX, domainStart, domainEnd } = useMemo(() => {
    const start = new Date(rangeMode === 'all' ? '2023-05-01' : '2026-07-15');
    const end = new Date('2027-01-15');
    const sc = scaleTime().domain([start, end]).range([185, 865]).clamp(true);
    const tks =
      rangeMode === 'all'
        ? [
            new Date('2023-06-01'),
            new Date('2024-01-01'),
            new Date('2025-01-01'),
            new Date('2026-01-01'),
            new Date('2026-07-01'),
            new Date('2027-01-01'),
          ]
        : [
            new Date('2026-08-01'),
            new Date('2026-09-01'),
            new Date('2026-10-01'),
            new Date('2026-11-01'),
            new Date('2026-12-01'),
            new Date('2027-01-01'),
          ];
    const vx = sc(new Date(validAt || '2026-12-03'));
    return { xScale: sc, ticks: tks, validCursorX: vx, domainStart: start, domainEnd: end };
  }, [validAt, rangeMode]);

  // Compute dynamic Y coordinates for each lane based on packed row count
  const laneLayouts = useMemo(() => {
    let curY = 34;
    return lanes.map((lane) => {
      const packed = packLaneRows(lane.segments || []);
      const rowCount = Math.max(1, ...packed.map((p) => p.row + 1));
      const height = Math.max(66, 26 + rowCount * 28);
      const layout = { lane, packed, rowCount, y: curY, height };
      curY += height + 6;
      return layout;
    });
  }, [lanes]);

  const svgHeight = Math.max(290, (laneLayouts[laneLayouts.length - 1]?.y ?? 240) + (laneLayouts[laneLayouts.length - 1]?.height ?? 60) + 28);
  const selectedLane = allLanes.find((l) => l.lane_id === focusLane) || allLanes[0];

  const handleSvgScrub = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * 900;
    if (svgX < 185 || svgX > 865) return;
    const dt = xScale.invert(svgX);
    if (dt >= domainStart && dt <= domainEnd) {
      setValidAt(dt.toISOString().slice(0, 10));
    }
  };

  const presets = [
    { label: '20 Nov · as known 01 Dec', v: '2026-11-20', k: '2026-12-01' },
    { label: '01 Jun 2025 · Pune era', v: '2025-06-01', k: '2025-12-01' },
    { label: 'Now (03 Dec 2026)', v: '2026-12-03', k: '' },
  ];

  // Key slot answers for right panel
  const slotAnswers: any[] = data?.slot_answers || [];
  const visibleSlots = showAllLanes
    ? slotAnswers
    : slotAnswers.filter((s) =>
        ['Asha Rao::residence', 'Project Kestrel::launch_date', 'Project Kestrel::budget', 'Asha Rao::meeting_time'].includes(
          `${s.entity_name}::${s.attribute}`
        )
      );

  // Two Clocks rows for selected lane
  const twoClockRows = useMemo(() => {
    const segs: any[] = selectedLane?.segments || [];
    if (!segs.length) return [];
    const sorted = [...segs].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
    const distinctDates = Array.from(new Set(sorted.map((s) => s.recorded_at.slice(0, 10))));
    const latestRec = distinctDates[distinctDates.length - 1];
    const earlierSegs = sorted.filter((s) => s.recorded_at.slice(0, 10) < latestRec);
    return [
      { label: `recorded ${latestRec}`, segs: sorted, isEarlier: false },
      ...(earlierSegs.length > 0 ? [{ label: `recorded by ${earlierSegs[earlierSegs.length - 1].recorded_at.slice(0, 10)}`, segs: earlierSegs, isEarlier: true }] : []),
    ];
  }, [selectedLane]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '14px 18px', height: '100%', overflow: 'hidden' }}>
      {/* Top Header + Presets */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <h1 className="display-font" style={{ margin: 0, fontSize: 22, fontWeight: 600 }}>
          What did we believe, and when?
        </h1>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {presets.map((p) => (
            <button
              key={p.label}
              className="btn"
              style={{ padding: '4px 9px', fontSize: 11, borderRadius: 2 }}
              onClick={() => {
                setValidAt(p.v);
                setKnownAt(p.k);
                setRangeMode(p.v.startsWith('2025') ? 'all' : '2026');
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Dual Clock Selectors */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 78px', gap: 10 }}>
        <div className="panel" style={{ padding: '10px 14px', borderColor: 'rgba(110, 231, 183, 0.45)', borderRadius: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--accent-mint)', letterSpacing: '0.06em' }}>
              VALID TIME · true in the world on
            </div>
            <div className="display-font" style={{ fontSize: 21, fontWeight: 500, marginTop: 2 }}>{formatHumanDate(validAt)}</div>
          </div>
          <input className="input mono" type="date" value={validAt} onChange={(e) => setValidAt(e.target.value)} style={{ width: 142, borderRadius: 2 }} />
        </div>

        <div className="panel" style={{ padding: '10px 14px', borderColor: 'rgba(180, 155, 245, 0.45)', borderRadius: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--accent-lavender)', letterSpacing: '0.06em' }}>
              RECORDED TIME · using what the system knew on
            </div>
            <div className="display-font" style={{ fontSize: 21, fontWeight: 500, marginTop: 2 }}>
              {knownAt ? formatHumanDate(knownAt) : 'now (all recorded)'}
            </div>
          </div>
          <input className="input mono" type="date" value={knownAt} onChange={(e) => setKnownAt(e.target.value)} style={{ width: 142, borderRadius: 2 }} />
        </div>

        <button
          className="btn"
          style={{ height: '100%', borderRadius: 2, fontSize: 12 }}
          onClick={() => {
            setValidAt('2026-12-03');
            setKnownAt('');
          }}
        >
          now
        </button>
      </div>

      {/* Main Content Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 330px', gap: 14, flex: 1, minHeight: 0 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, minHeight: 0, overflowY: 'auto', paddingRight: 2, paddingBottom: 4 }}>
          {/* SVG Swimlane Timeline */}
          <div className="panel" style={{ padding: 14, overflowX: 'auto', borderRadius: 2, flexShrink: 0, borderColor: 'rgba(255, 255, 255, 0.18)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <div className="mono" style={{ fontSize: 10, color: 'var(--accent-mint)', letterSpacing: '0.06em' }}>
                VALID TIME → (click timeline axis to scrub date · click lane for Two Clocks)
              </div>
              <div style={{ display: 'flex', gap: 5 }}>
                <button
                  className="btn mono"
                  style={{ padding: '2px 8px', fontSize: 10, borderRadius: 2 }}
                  onClick={() => setShowAllLanes((v) => !v)}
                >
                  {showAllLanes ? `Key 4 lanes` : `All ${allLanes.length} lanes`}
                </button>
                <button
                  className={`btn ${rangeMode === '2026' ? 'btn-primary' : ''}`}
                  style={{ padding: '2px 8px', fontSize: 10, borderRadius: 2 }}
                  onClick={() => setRangeMode('2026')}
                >
                  2026 Focus
                </button>
                <button
                  className={`btn ${rangeMode === 'all' ? 'btn-primary' : ''}`}
                  style={{ padding: '2px 8px', fontSize: 10, borderRadius: 2 }}
                  onClick={() => setRangeMode('all')}
                >
                  All History
                </button>
              </div>
            </div>

            <svg
              ref={svgRef}
              viewBox={`0 0 900 ${svgHeight}`}
              onClick={handleSvgScrub}
              style={{ width: '100%', minWidth: 720, height: 'auto', cursor: 'crosshair' }}
            >
              <defs>
                <pattern id="hatchPattern" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
                  <line x1="0" y1="0" x2="0" y2="6" stroke="#e5a95c" strokeWidth="1.5" strokeOpacity="0.6" />
                </pattern>
              </defs>

              {/* Time grid ticks */}
              {ticks.map((tk) => {
                const x = xScale(tk);
                const lbl =
                  tk.getMonth() === 0 && tk.getFullYear() === 2027
                    ? 'Jan 27'
                    : rangeMode === 'all'
                    ? tk.toLocaleString('en-US', { month: 'short', year: '2-digit' })
                    : tk.toLocaleString('en-US', { month: 'short' });
                return (
                  <g key={tk.toISOString()}>
                    <line x1={x} y1={20} x2={x} y2={svgHeight - 16} stroke="#1d2129" strokeWidth={1} />
                    <text x={x} y={13} fill="#6c7482" fontSize="10" fontFamily="JetBrains Mono" textAnchor="middle">
                      {lbl}
                    </text>
                  </g>
                );
              })}

              {/* Swimlanes */}
              {laneLayouts.map(({ lane, packed, y, height }) => {
                const isFocused = lane.lane_id === selectedLane?.lane_id;
                const isLaunchLane = lane.attribute === 'launch_date';
                const hasCoexist = new Set(lane.segments.map((s: any) => s.context)).size > 1;
                const hasDisputed = lane.segments.some((s: any) => s.status_then === 'disputed');

                return (
                  <g key={lane.lane_id} style={{ cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); setFocusLane(lane.lane_id); }}>
                    <rect x={4} y={y} width={888} height={height} fill={isFocused ? 'rgba(110, 231, 183, 0.03)' : 'transparent'} rx={2} />
                    <line x1={4} y1={y + height} x2={892} y2={y + height} stroke="#1a1d24" strokeWidth={1} />

                    <text x={10} y={y + 22} fill={isFocused ? '#6ee7b7' : '#eceef2'} fontSize="11.5" fontWeight="600">
                      {lane.entity_name.replace('Project ', '').replace(' Rao', '')} · {lane.attribute.replace(/_/g, ' ')}
                    </text>
                    {hasCoexist && (
                      <text x={10} y={y + 37} fill="#6c7482" fontSize="9.5" fontFamily="JetBrains Mono">
                        coexist
                      </text>
                    )}

                    {packed.map(({ row, seg }) => {
                      const dFrom = new Date(seg.valid_from || '2026-07-15');
                      const dTo = seg.valid_to ? new Date(seg.valid_to) : new Date('2027-01-12');
                      const x1 = xScale(dFrom);
                      const x2 = Math.max(x1 + 36, xScale(dTo));
                      const barY = y + 8 + row * 26;
                      const barH = 20;
                      const unknownThen = !seg.known_at_selected_time;
                      const isDisputed = seg.status_then === 'disputed';
                      const isCurrentThen = seg.status_then === 'current' && seg.known_at_selected_time;
                      const stroke = isDisputed ? '#e56b7a' : unknownThen ? '#6c7482' : isCurrentThen ? '#6ee7b7' : '#8a93a3';
                      const fill = seg.valid_time_uncertain
                        ? 'url(#hatchPattern)'
                        : isDisputed
                        ? 'rgba(229, 107, 122, 0.10)'
                        : unknownThen
                        ? 'transparent'
                        : isCurrentThen
                        ? 'rgba(110, 231, 183, 0.10)'
                        : 'rgba(255, 255, 255, 0.02)';

                      const labelText =
                        hasCoexist && seg.context !== 'default'
                          ? `${seg.value} · context: ${seg.context}`
                          : unknownThen
                          ? `${seg.value} (later)`
                          : seg.value;

                      return (
                        <g key={seg.claim_id} onClick={(e) => { e.stopPropagation(); onSelectClaim(seg.claim_id); }}>
                          {/* Decision milestone dot at top edge */}
                          {seg.version > 1 && (
                            <circle
                              cx={x1}
                              cy={y + 3}
                              r={3.5}
                              fill={seg.value.includes('Indiranagar') ? '#b49bf5' : isDisputed ? '#e56b7a' : '#e5a95c'}
                            />
                          )}

                          <rect
                            x={x1}
                            y={barY}
                            width={x2 - x1}
                            height={barH}
                            rx={1}
                            fill={fill}
                            stroke={stroke}
                            strokeWidth={1}
                            strokeDasharray={unknownThen ? '3 3' : undefined}
                          />

                          {/* Hatched start-uncertainty accent on Indiranagar */}
                          {unknownThen && seg.value.includes('Indiranagar') && (
                            <rect x={x1 - 10} y={barY} width={10} height={barH} fill="url(#hatchPattern)" stroke="#e5a95c" strokeWidth={0.8} />
                          )}

                          <text
                            x={x1 + 6}
                            y={barY + 13.5}
                            fill={unknownThen ? '#7c8594' : isDisputed ? '#f2a0aa' : '#eceef2'}
                            fontSize="10"
                            fontFamily="JetBrains Mono"
                          >
                            {labelText.slice(0, Math.max(10, Math.floor((x2 - x1) / 7)))}
                          </text>
                        </g>
                      );
                    })}

                    {/* Disputed overlap pill */}
                    {hasDisputed && (
                      <g>
                        <rect x={xScale(new Date('2026-09-15'))} y={y + 34} width={118} height={18} rx={1} fill="#121417" stroke="#e56b7a" strokeWidth={0.9} />
                        <text x={xScale(new Date('2026-09-15')) + 6} y={y + 46.5} fill="#e56b7a" fontSize="9.5" fontFamily="JetBrains Mono">
                          overlap: disputed
                        </text>
                      </g>
                    )}

                    {/* Planned launch date diamonds ◇ under launch_date lane */}
                    {isLaunchLane && (
                      <g>
                        <text x={xScale(new Date('2026-07-20'))} y={y + 42} fill="#6c7482" fontSize="9" fontFamily="JetBrains Mono">
                          bars show when each plan was in force · ◇ marks planned date
                        </text>
                        {[
                          { dt: '2026-11-15', lbl: '15 Nov' },
                          { dt: '2026-11-30', lbl: '30 Nov' },
                          { dt: '2026-12-18', lbl: '18 Dec' },
                        ].map((m) => {
                          const mx = xScale(new Date(m.dt));
                          const my = y + 54;
                          return (
                            <g key={m.dt}>
                              <polygon points={`${mx},${my - 4} ${mx + 4},${my} ${mx},${my + 4} ${mx - 4},${my}`} fill="none" stroke="#e5a95c" strokeWidth={1.2} />
                              <text x={mx + 7} y={my + 3} fill="#a1a8b5" fontSize="9" fontFamily="JetBrains Mono">{m.lbl}</text>
                            </g>
                          );
                        })}
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Vertical Valid-Time Cursor */}
              <line x1={validCursorX} y1={18} x2={validCursorX} y2={svgHeight - 18} stroke="#6ee7b7" strokeWidth={1.8} />
              <rect x={validCursorX - 6} y={14} width={12} height={7} rx={1} fill="#6ee7b7" />
              <rect x={validCursorX - 30} y={svgHeight - 20} width={60} height={17} rx={1} fill="#121417" stroke="#6ee7b7" />
              <text x={validCursorX} y={svgHeight - 8} fill="#6ee7b7" fontSize="9.5" fontFamily="JetBrains Mono" textAnchor="middle">
                {validAt.slice(5)}
              </text>
            </svg>
          </div>

          {/* Two Clocks Bitemporal SVG Matrix */}
          <div className="panel" style={{ padding: 14, overflowX: 'auto', borderRadius: 2, flexShrink: 0, borderColor: 'rgba(255, 255, 255, 0.22)' }}>
            <div className="section-kicker" style={{ marginBottom: 8 }}>
              TWO CLOCKS · {selectedLane ? `${selectedLane.entity_name} · ${selectedLane.attribute.replace(/_/g, ' ')}` : 'slot'}, as recorded (up) against valid time (across)
            </div>
            <svg viewBox="0 0 900 112" style={{ width: '100%', minWidth: 720, height: 'auto' }}>
              <text x={10} y={14} fill="#6c7482" fontSize="9.5" fontFamily="JetBrains Mono">↑ recorded time</text>
              {twoClockRows.map((row, rIdx) => {
                const ry = 28 + rIdx * 32;
                return (
                  <g key={row.label}>
                    <text x={10} y={ry + 14} fill={row.isEarlier ? '#a1a8b5' : '#6c7482'} fontSize="9.5" fontFamily="JetBrains Mono">
                      {row.label}
                    </text>
                    {row.segs.map((seg: any) => {
                      const x1 = xScale(new Date(seg.valid_from || '2026-07-15'));
                      const x2 = Math.max(x1 + 40, xScale(seg.valid_to ? new Date(seg.valid_to) : new Date('2027-01-12')));
                      const isLater = !seg.known_at_selected_time;
                      return (
                        <g key={row.label + seg.claim_id} style={{ cursor: 'pointer' }} onClick={() => onSelectClaim(seg.claim_id)}>
                          <rect
                            x={x1}
                            y={ry}
                            width={x2 - x1}
                            height={20}
                            rx={1}
                            fill={isLater ? 'rgba(180, 155, 245, 0.14)' : 'rgba(110, 231, 183, 0.08)'}
                            stroke={isLater ? '#b49bf5' : seg.status_now === 'disputed' ? '#e56b7a' : '#6ee7b7'}
                            strokeWidth={1}
                          />
                          <text x={x1 + 6} y={ry + 13} fill="#eceef2" fontSize="9.5" fontFamily="JetBrains Mono">
                            {isLater ? `+ ${seg.value}` : seg.value}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                );
              })}

              {/* Synchronized Valid-Time Cursor on Two Clocks */}
              <line x1={validCursorX} y1={8} x2={validCursorX} y2={98} stroke="#6ee7b7" strokeWidth={1.6} />
              {twoClockRows.length > 1 && <circle cx={validCursorX} cy={70} r={4} fill="#7aa2f7" />}
              <text x={185} y={106} fill="#6c7482" fontSize="9.5" fontFamily="JetBrains Mono">
                - dashed line: knowledge as of {knownAt ? formatHumanDate(knownAt) : 'now'}
              </text>
            </svg>
          </div>
        </div>

        {/* Right Panel: Answer at This Point + Hindsight */}
        <div className="panel" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14, minHeight: 0, overflowY: 'auto', borderRadius: 2 }}>
          <div>
            <div className="section-kicker">ANSWER AT THIS POINT</div>
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
              On <b style={{ color: 'var(--accent-mint)' }}>{formatHumanDate(validAt)}</b>, as known on{' '}
              <b style={{ color: 'var(--accent-lavender)' }}>{knownAt ? formatHumanDate(knownAt) : 'now'}</b>:
            </div>
          </div>

          {visibleSlots.map((slot: any) => {
            const isDisputed = slot.summary_state === 'disputed';
            const isSplit = slot.summary_state === 'context_split';
            return (
              <div key={`${slot.entity_name}-${slot.attribute}`} style={{ borderBottom: '1px solid rgba(36, 40, 48, 0.55)', paddingBottom: 10 }}>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 3 }}>
                  {slot.attribute.replace(/_/g, ' ')}
                </div>

                {isDisputed ? (
                  <>
                    <div className="display-font" style={{ fontSize: 18, fontWeight: 600, color: 'var(--accent-rose)' }}>
                      Disputed
                    </div>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {slot.claims.map((c: any) => c.value).join(' and ')} both on record
                    </div>
                  </>
                ) : isSplit ? (
                  <>
                    <div className="display-font" style={{ fontSize: 16, fontWeight: 600 }}>Depends on context</div>
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {slot.claims.map((c: any) => `${c.context}: ${c.value}`).join(' · ')}
                    </div>
                  </>
                ) : (
                  slot.claims.map((c: any) => (
                    <div key={c.claim_id} style={{ cursor: 'pointer' }} onClick={() => onSelectClaim(c.claim_id)}>
                      <div className="display-font" style={{ fontSize: 18, fontWeight: 600, color: 'var(--accent-mint)' }}>
                        {c.value}
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 1 }}>
                        {c.claim_id} · {c.valid_from || '?'} → {c.valid_to || 'open'}
                      </div>
                    </div>
                  ))
                )}
              </div>
            );
          })}

          {data?.hindsight && data.hindsight.length > 0 && (
            <div style={{ border: '1px solid rgba(229, 169, 92, 0.5)', borderRadius: 2, padding: 12, background: 'rgba(229, 169, 92, 0.04)' }}>
              <div className="mono" style={{ fontSize: 10, color: 'var(--accent-amber)', marginBottom: 6 }}>
                HINDSIGHT (known today, not on {knownAt})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {data.hindsight.slice(0, 4).map((h: any) => (
                  <div key={h.claim_id} style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    • {h.note}
                  </div>
                ))}
              </div>
            </div>
          )}

          {data?.diff && (data.diff.added?.length > 0 || data.diff.status_changes?.length > 0) && (
            <div className="panel-elevated" style={{ padding: 10, borderRadius: 2 }}>
              <div className="mono" style={{ fontSize: 10, color: 'var(--accent-lavender)', marginBottom: 4 }}>
                CHANGES ({data.diff.from_known_at} → {data.diff.to_known_at})
              </div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                +{data.diff.added?.length || 0} recorded · {data.diff.status_changes?.length || 0} status transitions
              </div>
            </div>
          )}

          <div className="mono" style={{ marginTop: 'auto', fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ color: 'var(--accent-amber)' }}>● amber: replace decision</span>
            <span style={{ color: 'var(--accent-lavender)' }}>● lavender: modify decision</span>
            <span>▨ hatched: uncertain date</span>
            <span>- dashed: not true / not current then</span>
          </div>
        </div>
      </div>
    </div>
  );
};
