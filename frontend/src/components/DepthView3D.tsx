import React, { useMemo, useRef, useState } from 'react';
import type { GraphEdge, GraphNode, GraphResponse } from '../types';
import { relationColor, statusColor } from './Badges';

interface DepthView3DProps {
  graph: GraphResponse;
  selectedNodeId: string | null;
  selectedEdgeId?: string | null;
  hasActiveFilter?: boolean;
  onSelectNode: (id: string) => void;
  onSelectEdge: (edge: GraphEdge) => void;
}

interface LayerDef {
  idx: 0 | 1 | 2;
  nz: number;
  label: string;
  stroke: string;
  gridStroke: string;
  fill: string;
}

const SHORT_LABELS: Record<string, string> = {
  'Bengaluru, Indiranagar': 'Indiranagar',
  'Ships 18 Dec': '18 Dec',
  'Ships 30 Nov': '30 Nov',
  'Email goes 07 Dec': 'email',
  'Client demo 04 Dec': 'demo',
};

function fmtPeriodLabel(timestamps: number[]): string {
  if (!timestamps.length) return 'recorded: —';
  const minD = new Date(Math.min(...timestamps));
  const maxD = new Date(Math.max(...timestamps));
  const fmtOne = (d: Date) =>
    d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const fmtMonYr = (d: Date) =>
    d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

  const diffDays = (maxD.getTime() - minD.getTime()) / 86400000;
  if (diffDays <= 2) {
    return `recorded: ${fmtOne(maxD)}`;
  }
  if (minD.getUTCFullYear() === maxD.getUTCFullYear()) {
    const m1 = minD.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
    const m2 = maxD.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
    return m1 === m2 ? `recorded: ${fmtMonYr(maxD)}` : `recorded: ${m1}–${m2} ${maxD.getUTCFullYear()}`;
  }
  return `recorded: ${fmtMonYr(minD)}–${fmtMonYr(maxD)}`;
}

function hashCoord(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/**
 * Interactive Isometric Recorded-Time Depth View:
 * - 3 isometric planes stratified by `recorded_at` period
 * - Vertical threads show cross-period revision chains (`REPLACED_BY`, `REFINES`)
 * - Flat links show intra-period relationships (`DEPENDS_ON`, `CONFLICTS_WITH`, etc.)
 * - Mouse drag pans, wheel zooms, Yaw/Tilt adjusts angle, click inspects claims & edges
 */
export const DepthView3D: React.FC<DepthView3DProps> = ({
  graph,
  selectedNodeId,
  selectedEdgeId,
  hasActiveFilter = false,
  onSelectNode,
  onSelectEdge,
}) => {
  const [yawDeg, setYawDeg] = useState(45);
  const [pitchDeg, setPitchDeg] = useState(28);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  const scene = useMemo(() => {
    const claimNodes = graph.nodes.filter((n) => n.kind === 'claim');
    if (!claimNodes.length) {
      return {
        planes: [] as Array<LayerDef & { corners: { sx: number; sy: number }[]; gridLines: { x1: number; y1: number; x2: number; y2: number }[]; labelPos: { sx: number; sy: number } }>,
        pts: new Map<string, { sx: number; sy: number; layer: 0 | 1 | 2; featured: boolean; displayLabel: string; node: GraphNode }>(),
        renderedEdges: [] as Array<{ edge: GraphEdge; sp: { sx: number; sy: number }; tp: { sx: number; sy: number }; vertical: boolean }>,
      };
    }

    // Parse recorded_at timestamps for dynamic 3-plane stratification
    const parsedTimes = claimNodes.map((n) => {
      const ts = Date.parse((n.data.recorded_at as string) || '') || Date.now();
      return { id: n.id, ts };
    });
    const sortedTs = [...parsedTimes].map((p) => p.ts).sort((a, b) => a - b);
    const minTs = sortedTs[0];
    const maxTs = sortedTs[sortedTs.length - 1];
    const spanDays = (maxTs - minTs) / 86400000;

    // Adaptive thresholds: latest batch within 1.5 days on top plane, mid transitions on middle plane, earlier foundation on bottom plane
    let highCut = maxTs - 1.5 * 86400000;
    let lowCut = minTs + (highCut - minTs) * 0.42;
    if (spanDays > 120) {
      // Split foundational era (< Sep 2026) from intermediate planning era
      const candidateCut = sortedTs[Math.floor(sortedTs.length * 0.34)];
      lowCut = Math.min(highCut - 86400000, candidateCut + 15 * 86400000);
    } else if (spanDays < 1) {
      highCut = maxTs;
      lowCut = minTs;
    }

    const layerByNodeId = new Map<string, 0 | 1 | 2>();
    const layerTimestamps: Record<0 | 1 | 2, number[]> = { 0: [], 1: [], 2: [] };
    for (const n of claimNodes) {
      const ts = Date.parse((n.data.recorded_at as string) || '') || maxTs;
      let layer: 0 | 1 | 2 = 1;
      if (spanDays < 1) {
        const ver = Number(n.data.version || 1);
        layer = ver >= 3 ? 2 : ver === 2 ? 1 : 0;
      } else if (ts >= highCut) {
        layer = 2;
      } else if (ts <= lowCut) {
        layer = 0;
      } else {
        layer = 1;
      }
      layerByNodeId.set(n.id, layer);
      layerTimestamps[layer].push(ts);
    }

    const planeZs: Record<0 | 1 | 2, number> = { 0: -1.0, 1: 0.0, 2: 1.0 };
    const layerDefs: LayerDef[] = [
      {
        idx: 2,
        nz: planeZs[2],
        label: fmtPeriodLabel(layerTimestamps[2]),
        stroke: 'rgba(110, 231, 183, 0.72)',
        gridStroke: 'rgba(110, 231, 183, 0.14)',
        fill: 'rgba(18, 26, 25, 0.42)',
      },
      {
        idx: 1,
        nz: planeZs[1],
        label: fmtPeriodLabel(layerTimestamps[1]),
        stroke: 'rgba(229, 169, 92, 0.76)',
        gridStroke: 'rgba(229, 169, 92, 0.14)',
        fill: 'rgba(24, 21, 18, 0.40)',
      },
      {
        idx: 0,
        nz: planeZs[0],
        label: fmtPeriodLabel(layerTimestamps[0]),
        stroke: 'rgba(140, 152, 175, 0.56)',
        gridStroke: 'rgba(140, 152, 175, 0.12)',
        fill: 'rgba(16, 18, 22, 0.42)',
      },
    ];

    // Identify featured nodes: cross-layer revision chains, intra-plane connected claims, and key demo chains
    const revisionEdgeTypes = new Set(['REPLACED_BY', 'REFINES']);
    const featuredIds = new Set<string>(['M-0007', 'M-0061', 'M-0188', 'M-0140', 'M-0189', 'M-0151', 'M-0163']);
    for (const e of graph.edges) {
      if (revisionEdgeTypes.has(e.relation_type) || e.relation_type === 'DEPENDS_ON' || e.relation_type === 'CONFLICTS_WITH') {
        if (layerByNodeId.has(e.source) && layerByNodeId.has(e.target)) {
          const sameLayer = layerByNodeId.get(e.source) === layerByNodeId.get(e.target);
          if (!sameLayer && revisionEdgeTypes.has(e.relation_type)) {
            featuredIds.add(e.source);
            featuredIds.add(e.target);
          }
          if (e.relation_type === 'DEPENDS_ON' && (e.target === 'M-0140' || e.target === 'M-0189')) {
            featuredIds.add(e.source);
            featuredIds.add(e.target);
          }
        }
      }
    }

    // Anchor coordinates per (entity_id, attribute) so vertical threads align perfectly in (u, v)!
    const chainAnchors = new Map<string, { u: number; v: number }>([
      ['ent-asha-rao::residence', { u: -0.38, v: 0.08 }],
      ['ent-project-kestrel::launch_date', { u: 0.36, v: -0.14 }],
      ['ent-marketing-email::email_schedule', { u: -0.06, v: 0.44 }],
      ['ent-client-demo::demo_date', { u: 0.38, v: 0.40 }],
    ]);

    const getChainAnchor = (n: GraphNode) => {
      const key = `${n.data.entity_id}::${n.data.attribute}`;
      if (chainAnchors.has(key)) return chainAnchors.get(key)!;
      const h1 = hashCoord(`${key}:u`);
      const h2 = hashCoord(`${key}:v`);
      // Spread non-anchor background claims across the [-0.82, 0.82] plane without clustering at center
      const u = (h1 * 1.64 - 0.82);
      const v = (h2 * 1.64 - 0.82);
      return { u, v };
    };

    const yaw = (yawDeg * Math.PI) / 180;
    const pitch = (pitchDeg * Math.PI) / 180;

    const projectPt = (u: number, v: number, nz: number) => {
      const rx = u * Math.cos(yaw) - v * Math.sin(yaw);
      const ry = u * Math.sin(yaw) + v * Math.cos(yaw);
      const sx = 490 + pan.x + rx * 235 * zoom;
      const sy = 278 + pan.y + ry * Math.sin(pitch) * 205 * zoom - nz * 158 * zoom;
      return { sx, sy };
    };

    // Track nodes sharing identical (layer, chainKey) so same-layer versions don't overlap identically
    const layerSlotCounts = new Map<string, number>();
    const pts = new Map<string, { sx: number; sy: number; layer: 0 | 1 | 2; featured: boolean; displayLabel: string; node: GraphNode }>();

    for (const n of claimNodes) {
      const layer = layerByNodeId.get(n.id) ?? 1;
      const anchor = getChainAnchor(n);
      const slotKey = `${layer}::${n.data.entity_id}::${n.data.attribute}`;
      const occ = layerSlotCounts.get(slotKey) || 0;
      layerSlotCounts.set(slotKey, occ + 1);

      const u = anchor.u + (occ > 0 ? (occ % 2 === 1 ? 0.14 : -0.14) : 0);
      const v = anchor.v + (occ > 0 ? 0.12 * Math.ceil(occ / 2) : 0);
      const { sx, sy } = projectPt(u, v, planeZs[layer]);

      const rawVal = String(n.data.value || n.label || n.id);
      const displayLabel = SHORT_LABELS[rawVal] || rawVal;
      const featured = hasActiveFilter || featuredIds.has(n.id) || n.id === selectedNodeId;
      pts.set(n.id, { sx, sy, layer, featured, displayLabel, node: n });
    }

    const planes = layerDefs.map((p) => {
      const corners = [
        projectPt(-1.05, -1.05, p.nz),
        projectPt(1.05, -1.05, p.nz),
        projectPt(1.05, 1.05, p.nz),
        projectPt(-1.05, 1.05, p.nz),
      ];
      const gridLines: { x1: number; y1: number; x2: number; y2: number }[] = [];
      const steps = 6;
      for (let i = 1; i < steps; i++) {
        const t = -1.05 + (2.1 * i) / steps;
        const a1 = projectPt(t, -1.05, p.nz);
        const a2 = projectPt(t, 1.05, p.nz);
        gridLines.push({ x1: a1.sx, y1: a1.sy, x2: a2.sx, y2: a2.sy });
        const b1 = projectPt(-1.05, t, p.nz);
        const b2 = projectPt(1.05, t, p.nz);
        gridLines.push({ x1: b1.sx, y1: b1.sy, x2: b2.sx, y2: b2.sy });
      }
      // Label near the right-most diamond vertex regardless of yaw
      const rightCorner = corners.reduce((best, c) => (c.sx > best.sx ? c : best), corners[0]);
      return {
        ...p,
        corners,
        gridLines,
        labelPos: { sx: rightCorner.sx + 16, sy: rightCorner.sy + 3 },
      };
    });

    const renderedEdges: Array<{ edge: GraphEdge; sp: { sx: number; sy: number }; tp: { sx: number; sy: number }; vertical: boolean }> = [];
    for (const e of graph.edges) {
      const sp = pts.get(e.source);
      const tp = pts.get(e.target);
      if (!sp || !tp) continue;
      const isCrossPlaneRev = sp.layer !== tp.layer && revisionEdgeTypes.has(e.relation_type);
      const isIntraHighlight =
        sp.layer === tp.layer &&
        (e.relation_type === 'DEPENDS_ON' || e.relation_type === 'CONFLICTS_WITH' || hasActiveFilter || sp.featured || tp.featured);
      if (!isCrossPlaneRev && !isIntraHighlight) continue;
      renderedEdges.push({
        edge: e,
        sp: { sx: sp.sx, sy: sp.sy },
        tp: { sx: tp.sx, sy: tp.sy },
        vertical: sp.layer !== tp.layer,
      });
    }

    return { planes, pts, renderedEdges };
  }, [graph.nodes, graph.edges, yawDeg, pitchDeg, pan, zoom, selectedNodeId, hasActiveFilter]);

  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    setZoom((z) => Math.max(0.65, Math.min(2.2, Number((z * factor).toFixed(2)))));
  };

  const handleMouseDown: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0) return;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false,
    };
  };

  const handleMouseMove: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragRef.current.moved = true;
    setPan({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy });
  };

  const handleMouseUp = () => {
    dragRef.current = null;
  };

  return (
    <div
      className="dot-grid"
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        cursor: dragRef.current ? 'grabbing' : 'grab',
        userSelect: 'none',
      }}
    >
      {/* Left Header + Interactive Angle/Reset Overlay matching Depth view design */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          left: 24,
          top: 20,
          zIndex: 4,
          maxWidth: 300,
          pointerEvents: 'auto',
        }}
      >
        <h2 className="display-font" style={{ margin: 0, fontSize: 28, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.15 }}>
          Depth = recorded time
        </h2>
        <p style={{ margin: '10px 0 14px', fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          Each plane is what was written during a period. Vertical threads are revision chains. Flat links are relationships inside one period.
        </p>

        <div
          className="mono"
          style={{
            display: 'inline-block',
            fontSize: 10,
            letterSpacing: '0.07em',
            padding: '4px 9px',
            borderRadius: 2,
            border: '1px solid rgba(229, 169, 92, 0.45)',
            color: 'var(--accent-amber)',
            background: 'rgba(229, 169, 92, 0.08)',
            marginBottom: 10,
          }}
        >
          RECORDED-TIME LAYERS · {scene.pts.size} claims
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 210 }}>
          <label className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>YAW {yawDeg}°</span>
            <input
              type="range"
              min={15}
              max={75}
              value={yawDeg}
              onChange={(e) => setYawDeg(Number(e.target.value))}
              style={{ width: 110, accentColor: 'var(--accent-mint)' }}
            />
          </label>
          <label className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>TILT {pitchDeg}°</span>
            <input
              type="range"
              min={16}
              max={48}
              value={pitchDeg}
              onChange={(e) => setPitchDeg(Number(e.target.value))}
              style={{ width: 110, accentColor: 'var(--accent-amber)' }}
            />
          </label>
          <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
            <button
              className="btn mono"
              style={{ padding: '3px 8px', fontSize: 10 }}
              onClick={() => {
                setYawDeg(45);
                setPitchDeg(28);
                setPan({ x: 0, y: 0 });
                setZoom(1);
              }}
            >
              Reset view
            </button>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', alignSelf: 'center' }}>
              drag pan · wheel {Math.round(zoom * 100)}%
            </span>
          </div>
        </div>
      </div>

      {/* Isometric Multi-Plane SVG */}
      <svg viewBox="0 0 1000 560" style={{ width: '100%', height: '100%', display: 'block' }}>
        <defs>
          <marker id="depth-arrow-amber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 8 5 L 0 9 z" fill="#e5a95c" />
          </marker>
          <marker id="depth-arrow-lavender" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 8 5 L 0 9 z" fill="#b49bf5" />
          </marker>
          <marker id="depth-arrow-sky" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
            <path d="M 0 1 L 8 5 L 0 9 z" fill="#7aa2f7" />
          </marker>
        </defs>

        {/* Render Bottom -> Middle -> Top planes back-to-front */}
        {[...scene.planes].reverse().map((pl) => {
          const ptsStr = pl.corners.map((c) => `${c.sx},${c.sy}`).join(' ');
          return (
            <g key={pl.idx}>
              <polygon points={ptsStr} fill={pl.fill} stroke={pl.stroke} strokeWidth={1.15} />
              {pl.gridLines.map((gl, idx) => (
                <line
                  key={idx}
                  x1={gl.x1}
                  y1={gl.y1}
                  x2={gl.x2}
                  y2={gl.y2}
                  stroke={pl.gridStroke}
                  strokeWidth={0.85}
                />
              ))}
              <text
                x={pl.labelPos.sx}
                y={pl.labelPos.sy}
                fill={pl.stroke}
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
              >
                {pl.label}
              </text>
            </g>
          );
        })}

        {/* Edges (vertical revision threads & intra-period flat links) */}
        {scene.renderedEdges.map(({ edge, sp, tp, vertical }) => {
          const color = relationColor(edge.relation_type);
          const dashed = edge.relation_type === 'DEPENDS_ON' || edge.relation_type === 'CONFLICTS_WITH';
          const isSel = selectedEdgeId === edge.id;
          let markerEnd: string | undefined;
          if (edge.relation_type === 'REPLACED_BY') markerEnd = 'url(#depth-arrow-amber)';
          else if (edge.relation_type === 'REFINES') markerEnd = 'url(#depth-arrow-lavender)';
          else if (edge.relation_type === 'DEPENDS_ON') markerEnd = 'url(#depth-arrow-sky)';
          return (
            <line
              key={edge.id}
              x1={sp.sx}
              y1={sp.sy}
              x2={tp.sx}
              y2={tp.sy}
              stroke={color}
              strokeWidth={isSel ? 3 : vertical ? 2.1 : 1.7}
              strokeDasharray={dashed ? '6 4' : undefined}
              strokeOpacity={isSel ? 1 : 0.9}
              markerEnd={markerEnd}
              style={{ cursor: 'pointer' }}
              onClick={(ev) => {
                ev.stopPropagation();
                onSelectEdge(edge);
              }}
            />
          );
        })}

        {/* Background (non-featured) nodes */}
        {Array.from(scene.pts.values())
          .filter((p) => !p.featured)
          .map(({ sx, sy, node, displayLabel }) => {
            const isHovered = hoveredNodeId === node.id;
            const isSel = selectedNodeId === node.id;
            return (
              <g
                key={node.id}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() => setHoveredNodeId(null)}
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (!dragRef.current?.moved) onSelectNode(node.id);
                }}
              >
                <circle
                  cx={sx}
                  cy={sy}
                  r={isSel || isHovered ? 5.5 : 2.3}
                  fill={isSel || isHovered ? statusColor(String(node.data.status || 'current')) : '#8c94a3'}
                  fillOpacity={isSel || isHovered ? 0.95 : 0.55}
                />
                {(isHovered || isSel) && (
                  <text x={sx + 10} y={sy + 4} fill="#eceef2" fontSize="11" fontFamily="JetBrains Mono, monospace">
                    {displayLabel}
                  </text>
                )}
              </g>
            );
          })}

        {/* Featured nodes (revision chains & intra-period dependents with soft halos) */}
        {Array.from(scene.pts.values())
          .filter((p) => p.featured)
          .map(({ sx, sy, node, displayLabel }) => {
            const st = String(node.data.status || 'current');
            const color =
              st === 'current'
                ? '#6ee7b7'
                : st === 'warning'
                ? '#e5a95c'
                : st === 'disputed'
                ? '#e56b7a'
                : '#9aa2b1';
            const isSel = selectedNodeId === node.id;
            const isHovered = hoveredNodeId === node.id;
            const labelLeft =
              displayLabel === 'Pune' || displayLabel === 'Bengaluru' || displayLabel === 'Indiranagar';
            return (
              <g
                key={node.id}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() => setHoveredNodeId(null)}
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (!dragRef.current?.moved) onSelectNode(node.id);
                }}
              >
                {/* Soft outer halo matching screenshot */}
                <circle
                  cx={sx}
                  cy={sy}
                  r={isSel || isHovered ? 13 : 10.5}
                  fill={color}
                  fillOpacity={isSel ? 0.28 : 0.16}
                  stroke={isSel ? '#ffffff' : 'none'}
                  strokeWidth={isSel ? 1 : 0}
                />
                <circle cx={sx} cy={sy} r={5.2} fill={color} />
                <text
                  x={labelLeft ? sx - 14 : sx + 14}
                  y={sy + 4}
                  textAnchor={labelLeft ? 'end' : 'start'}
                  fill="#eceef2"
                  fontSize="11.5"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {displayLabel}
                </text>
              </g>
            );
          })}
      </svg>
    </div>
  );
};
