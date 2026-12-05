import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  useNodesState,
  useReactFlow,
  type Node,
  type Edge,
  type NodeProps,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { api } from '../api';
import type { ClaimVersion, TabId } from '../types';
import { relationColor, statusColor } from '../components/Badges';
import { GraphInspector } from '../components/GraphInspector';
import { ForceGraph3DView } from '../components/ForceGraph3DView';

interface ExplorerViewProps {
  initialClaimId?: string | null;
  onNavigate: (tab: TabId) => void;
}

type ExplorerMode = 'mesh' | 'cluster' | 'memory' | 'galaxy3d';

/* --- Custom Nodes matching all 4 visual references --- */

const ClusterNode: React.FC<NodeProps> = ({ data, selected }) => {
  const d = data as any;
  const dots: any[] = d.dots || [];
  const internalEdges: { source: string; target: string; relation_type: string }[] = d.internal_edges || [];
  const showLabels = Boolean(d.showLabels);
  const size = Math.max(168, Math.min(268, 144 + dots.length * 10));
  const center = size / 2;

  const pts = dots.slice(0, 28).map((dot, i) => {
    if (dots.length === 1) {
      return { ...dot, x: center, y: center };
    }
    if (dots.length === 2) {
      return {
        ...dot,
        x: center + (i === 0 ? -size * 0.22 : size * 0.22),
        y: center + (i === 0 ? -18 : 22),
      };
    }
    const angle = i * 2.3999632 + 0.55;
    const r = Math.sqrt((i + 0.85) / Math.max(dots.length, 5)) * (size * 0.39);
    return {
      ...dot,
      x: center + Math.cos(angle) * r,
      y: center + Math.sin(angle) * r,
    };
  });
  const ptById = new Map(pts.map((p) => [p.id, p]));

  // Greedy bounding-box label placement to guarantee zero overlapping text inside each cluster
  const labelBoxes: Array<{
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    text: string;
    anchor: 'start' | 'end';
  }> = [];
  if (showLabels) {
    const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const offsets: Array<{ dx: number; dy: number; anchor: 'start' | 'end' }> = [
      { dx: 7, dy: 3, anchor: 'start' },
      { dx: -7, dy: 3, anchor: 'end' },
      { dx: 7, dy: -11, anchor: 'start' },
      { dx: -7, dy: -11, anchor: 'end' },
      { dx: 7, dy: 16, anchor: 'start' },
      { dx: -7, dy: 16, anchor: 'end' },
      { dx: 12, dy: -22, anchor: 'start' },
      { dx: 12, dy: 26, anchor: 'start' },
    ];
    for (const p of pts) {
      const text = String(p.value || '').slice(0, 18);
      if (!text) continue;
      const w = Math.max(34, text.length * 5.2 + 10);
      const h = 14;
      for (const off of offsets) {
        const tx = p.x + off.dx;
        const ty = p.y + off.dy;
        const bx1 = off.anchor === 'start' ? tx - 3 : tx - w + 3;
        const by1 = ty - 10;
        const bx2 = bx1 + w;
        const by2 = by1 + h;
        const hits = placed.some((b) => !(bx2 + 3 < b.x1 || bx1 - 3 > b.x2 || by2 + 2 < b.y1 || by1 - 2 > b.y2));
        if (!hits) {
          placed.push({ x1: bx1, y1: by1, x2: bx2, y2: by2 });
          labelBoxes.push({ id: p.id, x: tx, y: ty, w, h, text, anchor: off.anchor });
          break;
        }
      }
    }
  }
  const labelById = new Map(labelBoxes.map((l) => [l.id, l]));

  const conflictEdge = internalEdges.find((e) => e.relation_type === 'CONFLICTS_WITH');
  const conflictPt = conflictEdge ? ptById.get(conflictEdge.target) || ptById.get(conflictEdge.source) : pts.find((p) => p.status === 'disputed');
  const replaceEdge = internalEdges.find((e) => e.relation_type === 'REPLACED_BY' || e.relation_type === 'REFINES');
  const depEdge = internalEdges.find((e) => e.relation_type === 'DEPENDS_ON');
  const depPt = depEdge ? ptById.get(depEdge.source) : pts.find((p) => p.status === 'warning');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', cursor: d.panCanvasMode ? 'grab' : 'move', position: 'relative' }}>
      <div
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          background: selected ? 'rgba(110, 231, 183, 0.04)' : 'rgba(11, 13, 16, 0.48)',
          border: `1.2px solid ${
            selected
              ? 'rgba(110, 231, 183, 0.8)'
              : d.conflict_count > 0
              ? 'rgba(229, 107, 122, 0.45)'
              : 'rgba(255, 255, 255, 0.17)'
          }`,
          position: 'relative',
          overflow: 'visible',
        }}
      >
        <Handle type="target" position={Position.Left} style={{ opacity: 0, pointerEvents: 'none' }} />
        <Handle type="source" position={Position.Right} style={{ opacity: 0, pointerEvents: 'none' }} />

        <svg width={size} height={size} style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}>
          {pts.map((p, idx) => {
            const nxt1 = pts[(idx + 1) % pts.length];
            const nxt2 = pts[(idx + 3) % pts.length];
            return (
              <g key={`mesh-${p.id}-${idx}`}>
                {nxt1 && idx < pts.length - 1 && (
                  <line x1={p.x} y1={p.y} x2={nxt1.x} y2={nxt1.y} stroke="rgba(255, 255, 255, 0.1)" strokeWidth={0.75} />
                )}
                {nxt2 && idx < pts.length - 3 && (
                  <line x1={p.x} y1={p.y} x2={nxt2.x} y2={nxt2.y} stroke="rgba(255, 255, 255, 0.07)" strokeWidth={0.7} />
                )}
              </g>
            );
          })}

          {internalEdges.map((ie, idx) => {
            const sp = ptById.get(ie.source);
            const tp = ptById.get(ie.target);
            if (!sp || !tp) return null;
            const col = relationColor(ie.relation_type);
            const dashed = ie.relation_type === 'CONFLICTS_WITH' ? '3 3' : ie.relation_type === 'DEPENDS_ON' ? '5 3' : undefined;
            return (
              <line
                key={`ie-${idx}`}
                x1={sp.x}
                y1={sp.y}
                x2={tp.x}
                y2={tp.y}
                stroke={col}
                strokeWidth={ie.relation_type === 'REPLACED_BY' || ie.relation_type === 'CONFLICTS_WITH' ? 2 : 1.5}
                strokeDasharray={dashed}
              />
            );
          })}

          {pts.map((p) => {
            const isActive = p.status === 'current';
            const isSuperseded = p.status === 'superseded';
            const col = isSuperseded ? '#8a93a3' : p.status === 'current' ? (p.id.endsWith('8') || p.id.endsWith('0') ? '#6ee7b7' : '#eceef2') : statusColor(p.status);
            const isHighlightedEnd =
              (replaceEdge && (replaceEdge.source === p.id || replaceEdge.target === p.id)) ||
              (conflictEdge && (conflictEdge.source === p.id || conflictEdge.target === p.id));
            const lbl = labelById.get(p.id);
            return (
              <g key={p.id}>
                <title>{p.label}</title>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isActive ? 3.5 : isHighlightedEnd ? 3.8 : 2.6}
                  fill={isSuperseded ? '#0b0c0e' : col}
                  stroke={col}
                  strokeWidth={isSuperseded ? 1.1 : 0.8}
                  opacity={isSuperseded ? 0.65 : 0.96}
                />
                {lbl && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={lbl.anchor === 'start' ? lbl.x - 3 : lbl.x - lbl.w + 3}
                      y={lbl.y - 10}
                      width={lbl.w}
                      height={lbl.h}
                      rx={2}
                      fill="rgba(11, 12, 14, 0.88)"
                      stroke="rgba(255, 255, 255, 0.08)"
                      strokeWidth={0.6}
                    />
                    <text
                      x={lbl.x}
                      y={lbl.y}
                      textAnchor={lbl.anchor}
                      fill="#d7dce6"
                      fontSize="8.5"
                      fontFamily="JetBrains Mono"
                    >
                      {lbl.text}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {d.conflict_count > 0 && conflictPt && (
            <g style={{ pointerEvents: 'none' }}>
              <line x1={conflictPt.x} y1={conflictPt.y} x2={-18} y2={14} stroke="#e56b7a" strokeWidth={1.1} />
              <rect x={-166} y={4} width={166} height={20} rx={2} fill="#111317" stroke="#e56b7a" strokeWidth={1} />
              <text x={-158} y={17.5} fill="#f2a0aa" fontSize="9.5" fontFamily="JetBrains Mono">
                {d.conflict_count} open conflict in {d.cluster_name}
              </text>
            </g>
          )}

          {(d.warning_count > 0 || depEdge) && depPt && (
            <g style={{ pointerEvents: 'none' }}>
              <line x1={depPt.x} y1={depPt.y} x2={size + 22} y2={center - 6} stroke="#7aa2f7" strokeWidth={1.1} />
              <rect x={size + 14} y={center - 16} width={168} height={20} rx={2} fill="#111317" stroke="#7aa2f7" strokeWidth={1} />
              <text x={size + 22} y={center - 2.5} fill="#9ec0ff" fontSize="9.5" fontFamily="JetBrains Mono">
                dependency path · {d.warning_count || 1} at risk
              </text>
            </g>
          )}
        </svg>
      </div>
      <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 9, color: 'var(--text-primary)' }}>{d.cluster_name}</div>
      <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
        {d.claim_count} claim{d.claim_count === 1 ? '' : 's'}
      </div>
    </div>
  );
};

const EntityNode: React.FC<NodeProps> = ({ data, selected }) => {
  const d = data as any;
  return (
    <div
      title={`${d.label} (${d.entity_type}) · ${d.claim_count} claims`}
      style={{
        width: 116,
        height: 116,
        borderRadius: '50%',
        background: '#111317',
        border: `1.5px solid ${selected ? '#6ee7b7' : 'rgba(236, 238, 242, 0.52)'}`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: 12,
        cursor: d.panCanvasMode ? 'grab' : 'move',
        position: 'relative',
      }}
    >
      <div style={{ position: 'absolute', inset: 5, borderRadius: '50%', border: '1px solid rgba(255, 255, 255, 0.12)', pointerEvents: 'none' }} />
      <Handle type="target" position={Position.Left} style={{ opacity: 0, left: '50%', top: '50%', transform: 'translate(-50%, -50%)', pointerEvents: 'none' }} />
      <Handle type="source" position={Position.Right} style={{ opacity: 0, left: '50%', top: '50%', transform: 'translate(-50%, -50%)', pointerEvents: 'none' }} />
      <div style={{ fontWeight: 600, fontSize: 12.5 }}>{d.label}</div>
      <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginTop: 2 }}>{d.entity_type}</div>
    </div>
  );
};

const AttributeHubNode: React.FC<NodeProps> = ({ data, selected }) => {
  const d = data as any;
  const dots: any[] = d.dots || [];
  const showLabels = Boolean(d.showLabels);
  const ring = selected ? '#ffffff' : d.has_conflict ? '#e56b7a' : d.has_warning ? '#e5a95c' : '#6ee7b7';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', cursor: d.panCanvasMode ? 'grab' : 'move', position: 'relative' }}>
      {d.conflict_label && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            top: -14,
            right: -72,
            background: '#121417',
            border: '1px solid #e56b7a',
            color: '#f2a0aa',
            fontSize: 9.5,
            padding: '2px 7px',
            borderRadius: 2,
            whiteSpace: 'nowrap',
          }}
        >
          {d.conflict_label}
        </div>
      )}
      <div
        style={{
          width: 72,
          height: 72,
          borderRadius: '50%',
          background: '#111317',
          border: `1.5px solid ${ring}`,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          padding: 13,
          position: 'relative',
        }}
      >
        <Handle type="target" position={Position.Top} style={{ opacity: 0, left: '50%', top: '50%', transform: 'translate(-50%, -50%)', pointerEvents: 'none' }} />
        <Handle type="source" position={Position.Bottom} style={{ opacity: 0, left: '50%', top: '50%', transform: 'translate(-50%, -50%)', pointerEvents: 'none' }} />
        {dots.slice(0, 6).map((dot) => {
          const isHist = dot.status === 'superseded' || dot.status === 'quarantined';
          const col = statusColor(dot.status);
          return (
            <span
              key={dot.id}
              title={`${dot.id}: ${dot.value} (${dot.status})`}
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: isHist ? 'transparent' : col,
                border: `1.2px ${dot.status === 'quarantined' ? 'dashed' : 'solid'} ${col}`,
                opacity: isHist ? 0.7 : 1,
              }}
            />
          );
        })}
      </div>
      <div style={{ fontSize: 11.5, fontWeight: 500, marginTop: 5 }}>{d.attribute?.replace(/_/g, ' ')}</div>
      <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>
        {d.version_count} version{d.version_count === 1 ? '' : 's'}
      </div>
      {showLabels && dots.length > 0 && (
        <div className="mono" style={{ fontSize: 9, color: 'var(--accent-mint)', marginTop: 2, maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {dots[dots.length - 1].value}
        </div>
      )}
    </div>
  );
};

const LaneHeaderNode: React.FC<NodeProps> = ({ data }) => {
  const d = data as any;
  return (
    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', letterSpacing: '0.06em', pointerEvents: 'none' }}>
      {d.label}
    </div>
  );
};

const ClaimNode: React.FC<NodeProps> = ({ data, selected }) => {
  const d = data as any;
  const st: string = d.status || 'current';
  const borderCol =
    st === 'current'
      ? 'rgba(110, 231, 183, 0.78)'
      : st === 'disputed' || st === 'quarantined'
      ? 'rgba(229, 107, 122, 0.78)'
      : st === 'warning'
      ? 'rgba(229, 169, 92, 0.78)'
      : 'rgba(130, 138, 152, 0.45)';

  const statusTextCol =
    st === 'current'
      ? '#6ee7b7'
      : st === 'disputed' || st === 'quarantined'
      ? '#e56b7a'
      : st === 'warning'
      ? '#e5a95c'
      : '#8a93a3';

  const cornerStyle = (pos: React.CSSProperties): React.CSSProperties => ({
    position: 'absolute',
    width: 5,
    height: 5,
    background: '#0b0c0e',
    border: `1px solid ${selected ? '#ffffff' : borderCol}`,
    pointerEvents: 'none',
    ...pos,
  });

  const dateLine =
    st === 'quarantined'
      ? `forwarded / unverified`
      : st === 'warning'
      ? `basis changed`
      : d.valid_from && d.valid_to
      ? `${d.valid_from} → ${d.valid_to}`
      : d.valid_from
      ? `from ${d.valid_from}`
      : `recorded ${String(d.recorded_at || '').slice(0, 10)}`;

  return (
    <div
      style={{
        width: 215,
        background: st === 'current' ? '#111d1a' : '#131519',
        border: `${selected ? 1.8 : 1}px ${st === 'superseded' || st === 'quarantined' ? 'dashed' : 'solid'} ${selected ? '#ffffff' : borderCol}`,
        borderRadius: 1,
        padding: '9px 12px',
        cursor: d.panCanvasMode ? 'grab' : 'move',
        position: 'relative',
      }}
    >
      {/* Signature 4-corner square anchors from visual reference */}
      <span style={cornerStyle({ top: -3, left: -3 })} />
      <span style={cornerStyle({ top: -3, right: -3 })} />
      <span style={cornerStyle({ bottom: -3, left: -3 })} />
      <span style={cornerStyle({ bottom: -3, right: -3 })} />

      {/* 4-direction handles for horizontal chains & vertical branches */}
      <Handle type="target" position={Position.Left} style={{ opacity: 0 }} />
      <Handle type="source" position={Position.Right} style={{ opacity: 0 }} />
      <Handle type="source" position={Position.Bottom} id="bottom-s" style={{ opacity: 0 }} />
      <Handle type="target" position={Position.Top} id="top-t" style={{ opacity: 0 }} />
      <Handle type="source" position={Position.Top} id="top-s" style={{ opacity: 0 }} />
      <Handle type="target" position={Position.Bottom} id="bottom-t" style={{ opacity: 0 }} />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
          {d.display_id || `${d.claim_id} · v${d.version}`}
        </span>
        <span className="mono" style={{ fontSize: 9.5, fontWeight: 600, color: statusTextCol, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
          {st === 'quarantined' ? 'REJECTED' : st}
        </span>
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4, color: st === 'superseded' ? 'var(--text-secondary)' : 'var(--text-primary)' }}>
        {d.value}
      </div>
      <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
        {dateLine}
      </div>
    </div>
  );
};

const nodeTypes = {
  cluster: ClusterNode,
  entity: EntityNode,
  attribute_hub: AttributeHubNode,
  lane_header: LaneHeaderNode,
  claim: ClaimNode,
};

/* --- Inner Explorer Canvas --- */

const ExplorerInner: React.FC<ExplorerViewProps> = ({ initialClaimId, onNavigate }) => {
  const { fitView, getViewport, setViewport } = useReactFlow();
  const [mode, setMode] = useState<ExplorerMode>(initialClaimId ? 'memory' : 'mesh');
  const [galaxyInspectorOpen, setGalaxyInspectorOpen] = useState<boolean>(false);
  const [fit3dNonce, setFit3dNonce] = useState<number>(0);
  const [zoomPct, setZoomPct] = useState<number>(initialClaimId ? 100 : 22);
  const [dragTool, setDragTool] = useState<'pan' | 'node'>('pan');

  const [timeFilter, setTimeFilter] = useState<'now' | 'all' | 'historical'>('all');
  const [clusterFilter, setClusterFilter] = useState<string>('');
  const [entityFilter, setEntityFilter] = useState<string>('');
  const [contextFilter, setContextFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [relationFilter, setRelationFilter] = useState<string>('all');

  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [selectedClusterItem, setSelectedClusterItem] = useState<{ id: string; entityId: string; label: string } | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(initialClaimId || 'M-0188');
  const [selectedEdge, setSelectedEdge] = useState<any | null>(null);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);

  const backendZoomLevel: 'mesh' | 'cluster' | 'memory' = mode === 'galaxy3d' ? 'memory' : mode;

  useEffect(() => {
    if (initialClaimId) {
      setMode('memory');
      setSelectedNodeId(initialClaimId);
      setSelectedEdge(null);
    }
  }, [initialClaimId]);

  const effectiveStatus =
    statusFilter !== 'all'
      ? statusFilter
      : timeFilter === 'historical'
      ? 'superseded'
      : 'all';

  const metaQ = useQuery({ queryKey: ['metadata'], queryFn: api.metadata });
  const claimsQ = useQuery({ queryKey: ['claims'], queryFn: api.claims });
  const graphQ = useQuery({
    queryKey: ['graph', backendZoomLevel, entityFilter, clusterFilter, contextFilter, effectiveStatus, relationFilter],
    queryFn: () =>
      api.graph({
        zoom_level: backendZoomLevel,
        entity: entityFilter || undefined,
        cluster: clusterFilter || undefined,
        context: contextFilter,
        status: effectiveStatus,
        relation: relationFilter,
      }),
  });

  const claimsById = useMemo(() => {
    const map: Record<string, ClaimVersion> = {};
    for (const c of claimsQ.data?.claims || []) map[c.id] = c;
    return map;
  }, [claimsQ.data]);

  useEffect(() => {
    if (mode === 'memory' && !selectedNodeId && !selectedEdge && graphQ.data?.nodes?.length) {
      const preferred =
        graphQ.data.nodes.find((n) => n.id === 'M-0188') ||
        graphQ.data.nodes.find((n) => n.kind === 'claim');
      if (preferred) setSelectedNodeId(preferred.id);
    }
  }, [mode, graphQ.data, selectedEdge, selectedNodeId]);

  useEffect(() => {
    if (!graphQ.data) return;
    const showDotLabels = zoomPct >= 112;
    setNodes((prev) => {
      const prevPos = new Map(prev.map((p) => [p.id, p.position]));
      const sameTopology =
        prev.length === graphQ.data!.nodes.length &&
        prev.every((p, i) => p.id === graphQ.data!.nodes[i].id && p.type === graphQ.data!.nodes[i].kind);

      return graphQ.data!.nodes.map((n) => ({
        id: n.id,
        type: n.kind,
        position: sameTopology && prevPos.has(n.id) ? prevPos.get(n.id)! : { x: n.position.x, y: n.position.y },
        data: { ...n.data, label: n.label, showLabels: showDotLabels, panCanvasMode: dragTool === 'pan' },
        draggable: dragTool === 'node' && n.kind !== 'lane_header',
        selectable: n.kind !== 'lane_header',
        selected:
          n.kind === 'cluster'
            ? n.id === selectedClusterId
            : n.kind === 'entity' || n.kind === 'attribute_hub'
            ? n.id === selectedClusterItem?.id
            : n.id === selectedNodeId,
      }));
    });
  }, [graphQ.data, selectedNodeId, selectedClusterId, selectedClusterItem, zoomPct >= 112, dragTool, setNodes]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!graphQ.data) return [];
    return graphQ.data.edges.map((e) => {
      const col = relationColor(e.relation_type);
      const isSelected = selectedEdge?.id === e.id;
      const isMesh = backendZoomLevel === 'mesh';
      const dashed =
        !isMesh &&
        (e.relation_type === 'DEPENDS_ON' ||
          e.relation_type === 'CONFLICTS_WITH' ||
          e.relation_type === 'QUARANTINED_BY');
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.source_handle || undefined,
        targetHandle: e.target_handle || undefined,
        type:
          e.relation_type === 'HAS_ATTRIBUTE'
            ? 'straight'
            : e.source_handle === 'top-s' && e.target_handle === 'top-t'
            ? 'smoothstep'
            : 'default',
        pathOptions: e.source_handle === 'top-s' && e.target_handle === 'top-t' ? { offset: 40, borderRadius: 10 } : undefined,
        label: e.label || undefined,
        animated: !isMesh && e.relation_type === 'DEPENDS_ON' && Boolean(e.data?.flagged),
        style: {
          stroke: isSelected ? '#ffffff' : isMesh ? 'rgba(180, 190, 210, 0.28)' : e.relation_type === 'HAS_ATTRIBUTE' ? 'rgba(180, 190, 210, 0.28)' : col,
          strokeWidth: isSelected ? 3 : isMesh ? 1 : e.relation_type === 'HAS_ATTRIBUTE' ? 1 : 1.8,
          strokeDasharray: dashed ? '5 4' : undefined,
        },
        labelStyle: { fill: '#eceef2', fontSize: 10, fontFamily: 'JetBrains Mono' },
        labelBgStyle: { fill: '#121417', stroke: isSelected ? '#ffffff' : col, strokeWidth: isSelected ? 1.2 : 0.7 },
        labelBgPadding: [5, 2] as [number, number],
        labelBgBorderRadius: 2,
        markerEnd:
          !isMesh && e.relation_type !== 'HAS_ATTRIBUTE'
            ? { type: MarkerType.ArrowClosed, color: isSelected ? '#ffffff' : col, width: 14, height: 14 }
            : undefined,
        data: e.data,
      };
    });
  }, [graphQ.data, selectedEdge, backendZoomLevel]);

  useEffect(() => {
    if (mode === 'galaxy3d' || !graphQ.data?.nodes?.length) return;
    const t = setTimeout(() => {
      fitView({ padding: 0.14, duration: 240 });
    }, 60);
    return () => clearTimeout(t);
  }, [mode, backendZoomLevel, entityFilter, clusterFilter, contextFilter, effectiveStatus, relationFilter, graphQ.data?.nodes?.length, fitView]);

  const panBy = useCallback(
    (dx: number, dy: number) => {
      const vp = getViewport();
      setViewport({ x: vp.x + dx, y: vp.y + dy, zoom: vp.zoom }, { duration: 140 });
    },
    [getViewport, setViewport]
  );

  const handleViewportChange = useCallback((_ev: unknown, vp: Viewport) => {
    setZoomPct(Math.round(vp.zoom * 100));
  }, []);

  const switchMode = (next: ExplorerMode) => {
    setMode(next);
    if (next === 'mesh' || next === 'cluster') {
      setSelectedEdge(null);
      setGalaxyInspectorOpen(false);
    } else if (next === 'memory') {
      setSelectedEdge(null);
      setGalaxyInspectorOpen(false);
      if (!selectedNodeId) setSelectedNodeId('M-0188');
    } else if (next === 'galaxy3d') {
      setSelectedEdge(null);
      setGalaxyInspectorOpen(false);
    }
  };

  const linkedTimeline = useMemo(() => {
    const all = claimsQ.data?.claims || [];
    const targetId = selectedNodeId || selectedEdge?.source || selectedEdge?.target;
    const selected = all.find((c) => c.id === targetId);
    if (!selected) return [];
    return all
      .filter((c) => c.entity_id === selected.entity_id && c.attribute === selected.attribute && c.status !== 'quarantined')
      .sort((a, b) => (a.valid_from || '').localeCompare(b.valid_from || ''));
  }, [claimsQ.data, selectedNodeId, selectedEdge]);

  const entities = metaQ.data?.entities || [];
  const showInspector = mode === 'memory' || (mode === 'galaxy3d' && galaxyInspectorOpen);
  const selectedClusterNode = selectedClusterId ? graphQ.data?.nodes.find((n) => n.id === selectedClusterId) : null;

  return (
    <div style={{ display: 'flex', height: '100%', overflow: 'hidden' }}>
      {/* Left Main Diagram Column */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '12px 16px', gap: 10, minWidth: 0, height: '100%' }}>
        {/* Filter Row */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select className="select mono" style={{ width: 118, fontSize: 11 }} value={timeFilter} onChange={(e) => setTimeFilter(e.target.value as any)}>
            <option value="all">Time: all</option>
            <option value="now">Time: now</option>
            <option value="historical">Time: past</option>
          </select>

          <select className="select mono" style={{ width: 130, fontSize: 11 }} value={contextFilter} onChange={(e) => setContextFilter(e.target.value)}>
            <option value="all">Context: all</option>
            <option value="default">default</option>
            <option value="personal">personal</option>
            <option value="work">work</option>
            <option value="mentoring">mentoring</option>
            <option value="new_backend">new_backend</option>
            <option value="legacy_service">legacy_service</option>
          </select>

          <select className="select mono" style={{ width: 145, fontSize: 11 }} value={entityFilter} onChange={(e) => { setEntityFilter(e.target.value); setClusterFilter(''); }}>
            <option value="">Entity: all</option>
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.name}
              </option>
            ))}
          </select>

          <select className="select mono" style={{ width: 140, fontSize: 11 }} value={relationFilter} onChange={(e) => setRelationFilter(e.target.value)}>
            <option value="all">Relation: all</option>
            <option value="REPLACED_BY">replaces</option>
            <option value="REFINES">refines</option>
            <option value="CONFLICTS_WITH">conflicts</option>
            <option value="DEPENDS_ON">depends on</option>
            <option value="CORROBORATED_BY">corroborates</option>
          </select>

          <select className="select mono" style={{ width: 125, fontSize: 11 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">Status: all</option>
            <option value="current">current</option>
            <option value="superseded">superseded</option>
            <option value="disputed">disputed</option>
            <option value="warning">warning</option>
            <option value="quarantined">quarantined</option>
          </select>

          {(clusterFilter || entityFilter) && (
            <button
              className="btn mono"
              style={{ padding: '4px 9px', fontSize: 10.5, borderColor: 'var(--accent-mint)', color: 'var(--accent-mint)' }}
              onClick={() => {
                setClusterFilter('');
                setEntityFilter('');
              }}
            >
              All › {clusterFilter || entities.find((e) => e.id === entityFilter)?.name} ✕
            </button>
          )}
        </div>

        {/* Diagram Container: Dedicated Top Control Strip + Graph Canvas Strictly Below */}
        <div
          className="panel"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') { e.preventDefault(); panBy(0, 90); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); panBy(0, -90); }
            else if (e.key === 'ArrowLeft') { e.preventDefault(); panBy(90, 0); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); panBy(-90, 0); }
          }}
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            borderRadius: 2,
            outline: 'none',
          }}
        >
          {/* Integrated Top Header Bar Flush with Diagram Outline + Straight Line Below */}
          <div
            style={{
              flexShrink: 0,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              padding: '7px 12px',
              background: '#0d0f13',
              borderBottom: '1px solid var(--border-strong)',
              flexWrap: 'wrap',
            }}
          >
            {/* Left: Crisp White & Black 4-Mode Representation Switcher */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                padding: '3px',
                gap: 4,
                background: '#090b0e',
                border: '1.5px solid rgba(255, 255, 255, 0.72)',
                borderRadius: 4,
              }}
            >
              {(
                [
                  { id: 'mesh', num: '1', label: 'Mesh', tip: 'Topic clusters & cross-domain links (zoom in for labels)' },
                  { id: 'cluster', num: '2', label: 'Cluster', tip: 'Entities & radiating attribute hubs' },
                  { id: 'memory', num: '3', label: 'Memory', tip: 'Claim cards, revision chains & click any arrow to inspect relationships' },
                  { id: 'galaxy3d', num: '4', label: '3D', tip: '3D Constellation (orbit 360°, flow particles & click-to-fly)' },
                ] as const
              ).map((opt) => {
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    className="btn"
                    title={opt.tip}
                    style={{
                      padding: '6px 14px',
                      fontSize: 12.5,
                      border: 'none',
                      borderRadius: 3,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      background: active ? '#ffffff' : 'transparent',
                      color: active ? '#090b0e' : '#e2e6ee',
                      fontWeight: active ? 700 : 500,
                    }}
                    onClick={() => switchMode(opt.id)}
                  >
                    <span
                      className="mono"
                      style={{
                        fontSize: 10,
                        opacity: active ? 0.72 : 0.48,
                        fontWeight: 600,
                      }}
                    >
                      {opt.num}
                    </span>
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Right: Same-Row Canvas Controls (% | Pan/Move | Fit) */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {mode === 'galaxy3d' ? (
                <>
                  <span
                    className="panel mono"
                    style={{
                      fontSize: 10.5,
                      color: 'var(--accent-mint)',
                      padding: '4px 8px',
                      background: '#0a0c0f',
                      borderRadius: 2,
                    }}
                  >
                    WebGL 3D
                  </span>
                  {galaxyInspectorOpen && (
                    <button
                      className="btn mono"
                      style={{ padding: '4px 9px', fontSize: 10.5, background: '#0a0c0f', borderRadius: 2 }}
                      onClick={() => setGalaxyInspectorOpen(false)}
                    >
                      Hide panel
                    </button>
                  )}
                  <button
                    className="btn mono"
                    style={{ padding: '4px 9px', fontSize: 10.5, background: '#0a0c0f', borderRadius: 2 }}
                    onClick={() => setFit3dNonce((n) => n + 1)}
                  >
                    Fit
                  </button>
                </>
              ) : (
                <>
                  <span
                    className="panel mono"
                    style={{
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                      padding: '4px 8px',
                      background: '#0a0c0f',
                      borderRadius: 2,
                    }}
                  >
                    {zoomPct}%
                  </span>
                  <div className="panel" style={{ display: 'flex', padding: 2, gap: 2, background: '#0a0c0f', borderRadius: 2 }}>
                    <button
                      className="btn mono"
                      style={{
                        padding: '3px 8px',
                        fontSize: 10.5,
                        border: 'none',
                        background: dragTool === 'pan' ? 'var(--accent-mint-dim)' : 'transparent',
                        color: dragTool === 'pan' ? 'var(--accent-mint)' : 'var(--text-secondary)',
                      }}
                      onClick={() => setDragTool('pan')}
                    >
                      ✋ Pan
                    </button>
                    <button
                      className="btn mono"
                      style={{
                        padding: '3px 8px',
                        fontSize: 10.5,
                        border: 'none',
                        background: dragTool === 'node' ? 'var(--accent-amber-dim)' : 'transparent',
                        color: dragTool === 'node' ? 'var(--accent-amber)' : 'var(--text-secondary)',
                      }}
                      onClick={() => setDragTool('node')}
                    >
                      ✥ Move
                    </button>
                  </div>
                  <button
                    className="btn mono"
                    style={{ padding: '4px 9px', fontSize: 10.5, background: '#0a0c0f', borderRadius: 2 }}
                    onClick={() => fitView({ padding: 0.14, duration: 240 })}
                  >
                    Fit
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Diagram Canvas Strictly Below Header Line */}
          <div className="dot-grid" style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
            {((mode === 'mesh' && selectedClusterNode) || (mode === 'cluster' && (selectedClusterItem || clusterFilter || entityFilter))) && (
              <div
                className="mono"
                style={{
                  position: 'absolute',
                  left: 14,
                  top: 12,
                  zIndex: 10,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                {mode === 'cluster' && (clusterFilter || entityFilter) && (
                  <div
                    className="panel"
                    style={{
                      padding: '4px 9px',
                      fontSize: 10.5,
                      background: 'rgba(14, 16, 19, 0.92)',
                      borderRadius: 2,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    All › {clusterFilter || entities.find((e) => e.id === entityFilter)?.name}
                  </div>
                )}
                {mode === 'mesh' && selectedClusterNode && (
                  <button
                    className="btn mono"
                    style={{ padding: '4px 10px', fontSize: 10.5, borderColor: 'var(--accent-mint)', color: 'var(--accent-mint)' }}
                    onClick={() => {
                      setClusterFilter(selectedClusterNode.data.cluster_name as string);
                      switchMode('cluster');
                    }}
                  >
                    Inspect {selectedClusterNode.data.cluster_name} in Cluster →
                  </button>
                )}
                {mode === 'cluster' && selectedClusterItem && (
                  <button
                    className="btn mono"
                    style={{ padding: '4px 10px', fontSize: 10.5, borderColor: 'var(--accent-mint)', color: 'var(--accent-mint)' }}
                    onClick={() => {
                      setEntityFilter(selectedClusterItem.entityId);
                      switchMode('memory');
                    }}
                  >
                    Inspect {selectedClusterItem.label} in Memory →
                  </button>
                )}
              </div>
            )}

            {mode === 'galaxy3d' ? (
              <ForceGraph3DView
                graph={graphQ.data || { zoom_level: 'memory', nodes: [], edges: [], stats: {} }}
                selectedNodeId={selectedNodeId}
                selectedEdgeId={selectedEdge?.id || null}
                fitNonce={fit3dNonce}
                onSelectNode={(claimId) => {
                  setSelectedNodeId(claimId);
                  setSelectedEdge(null);
                  setGalaxyInspectorOpen(true);
                }}
                onSelectEdge={(edge) => {
                  setSelectedEdge(edge);
                  setSelectedNodeId(null);
                  setGalaxyInspectorOpen(true);
                }}
              />
            ) : (
              <>
                <ReactFlow
              nodes={nodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              proOptions={{ hideAttribution: true }}
              onNodesChange={onNodesChange}
              nodesDraggable={dragTool === 'node'}
              panOnDrag
              panOnScroll={false}
              zoomOnScroll
              zoomOnPinch
              minZoom={0.15}
              maxZoom={2.5}
              fitView
              fitViewOptions={{ padding: 0.14 }}
              onMove={handleViewportChange}
              onNodeClick={(_ev, node) => {
                if (node.type === 'cluster') {
                  setSelectedClusterId((prev) => (prev === node.id ? null : node.id));
                } else if (node.type === 'attribute_hub') {
                  const d = node.data as any;
                  setSelectedClusterItem((prev) =>
                    prev?.id === node.id ? null : { id: node.id, entityId: d.entity_id, label: `${d.entity_name} · ${d.attribute}` }
                  );
                } else if (node.type === 'entity') {
                  const d = node.data as any;
                  setSelectedClusterItem((prev) =>
                    prev?.id === node.id ? null : { id: node.id, entityId: node.id, label: d.label }
                  );
                } else if (node.type === 'claim') {
                  const targetCid = (node.data as any).claim_id || node.id;
                  setSelectedNodeId(targetCid);
                  setSelectedEdge(null);
                  setMode('memory');
                }
              }}
              onEdgeClick={(_ev, edge) => {
                if (backendZoomLevel === 'mesh' || backendZoomLevel === 'cluster') return;
                if (edge.data?.relation_type === 'HAS_ATTRIBUTE') return;
                setSelectedEdge(edge);
                setSelectedNodeId(null);
              }}
            >
              <Background gap={22} size={1} color="rgba(140, 152, 175, 0.14)" />
              <Controls showInteractive={false} />
              {(mode === 'mesh' || mode === 'cluster') && (
                <MiniMap
                  pannable
                  zoomable
                  nodeColor={(n) => (n.type === 'cluster' ? 'rgba(236, 238, 242, 0.35)' : statusColor((n.data as any)?.status || 'current'))}
                  maskColor="rgba(11, 12, 14, 0.72)"
                />
              )}
            </ReactFlow>

          {/* Directional Pan Pad */}
          <div
            className="panel"
            style={{
              position: 'absolute',
              right: mode === 'mesh' || mode === 'cluster' ? 224 : 14,
              bottom: 14,
              padding: 4,
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 22px)',
              gridTemplateRows: 'repeat(3, 22px)',
              gap: 2,
              zIndex: 5,
              background: 'rgba(14, 16, 19, 0.92)',
              borderRadius: 2,
            }}
            title="Pan canvas (or drag anywhere in Pan mode / use arrow keys)"
          >
            <div />
            <button className="btn mono" style={{ padding: 0, fontSize: 10 }} onClick={() => panBy(0, 120)} title="Move up">↑</button>
            <div />
            <button className="btn mono" style={{ padding: 0, fontSize: 10 }} onClick={() => panBy(120, 0)} title="Move left">←</button>
            <button className="btn mono" style={{ padding: 0, fontSize: 9 }} onClick={() => fitView({ padding: 0.14, duration: 220 })} title="Center">◎</button>
            <button className="btn mono" style={{ padding: 0, fontSize: 10 }} onClick={() => panBy(-120, 0)} title="Move right">→</button>
            <div />
            <button className="btn mono" style={{ padding: 0, fontSize: 10 }} onClick={() => panBy(0, -120)} title="Move down">↓</button>
            <div />
          </div>

            {/* Legend inside Mesh / Cluster */}
            {(mode === 'mesh' || mode === 'cluster') && (
              <div
                className="panel mono"
                style={{
                  position: 'absolute',
                  left: 14,
                  bottom: 14,
                  padding: '7px 12px',
                  fontSize: 10.5,
                  display: 'flex',
                  gap: 16,
                  zIndex: 5,
                  background: 'rgba(14, 16, 19, 0.92)',
                  borderRadius: 2,
                }}
              >
                <span style={{ color: '#e5a95c' }}>○→ replaces</span>
                <span style={{ color: '#b49bf5' }}>○→ refines</span>
                <span style={{ color: '#e56b7a' }}>○··○ conflicts</span>
                <span style={{ color: '#a3e635' }}>○··○ corroborates</span>
                <span style={{ color: '#7aa2f7' }}>○⇢ depends on</span>
                <span style={{ color: '#a1a8b5' }}>○—○ coexists</span>
              </div>
            )}
              </>
            )}
          </div>
        </div>

        {/* Sleek Linked Timeline Strip (in Memory mode) */}
        {mode === 'memory' && linkedTimeline.length > 0 && (
          <div className="panel" style={{ padding: '10px 14px', borderRadius: 2 }}>
            <div
              className="mono"
              style={{
                fontSize: 10.5,
                color: '#e6ebf2',
                fontWeight: 600,
                letterSpacing: '0.05em',
                marginBottom: 8,
              }}
            >
              LINKED TIMELINE · follows the selection ({linkedTimeline[0].entity_name} · {linkedTimeline[0].attribute})
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4 }}>
              {linkedTimeline.map((c) => {
                const isEdgeEnd = selectedEdge?.source === c.id || selectedEdge?.target === c.id;
                const isNodeSel = c.id === selectedNodeId;
                const barColor =
                  selectedEdge && isEdgeEnd
                    ? '#e5a95c'
                    : isNodeSel
                    ? '#6ee7b7'
                    : statusColor(c.status);
                return (
                  <div
                    key={c.id}
                    style={{ flex: 1, cursor: 'pointer', textAlign: 'center' }}
                    onClick={() => {
                      setSelectedNodeId(c.id);
                      setSelectedEdge(null);
                      setMode('memory');
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: isNodeSel || isEdgeEnd ? 600 : 400,
                        color: isNodeSel || isEdgeEnd ? 'var(--text-primary)' : 'var(--text-secondary)',
                        marginBottom: 4,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {c.value}
                    </div>
                    <div style={{ height: 4, background: barColor, borderRadius: 1, opacity: c.status === 'superseded' && !(selectedEdge && isEdgeEnd) ? 0.45 : 1 }} />
                    <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginTop: 4, textAlign: 'left' }}>
                      {c.valid_from || '?'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Bottom Legend Bar under Linked Timeline in Memory mode */}
        {mode === 'memory' && (
          <div
            className="panel mono"
            style={{
              padding: '6px 12px',
              fontSize: 10.5,
              display: 'flex',
              gap: 16,
              background: '#111317',
              borderRadius: 2,
            }}
          >
            <span style={{ color: '#e5a95c' }}>○→ replaces</span>
            <span style={{ color: '#b49bf5' }}>○→ refines</span>
            <span style={{ color: '#e56b7a' }}>○··○ conflicts</span>
            <span style={{ color: '#a3e635' }}>○··○ corroborates</span>
            <span style={{ color: '#7aa2f7' }}>○⇢ depends on</span>
            <span style={{ color: '#a1a8b5' }}>○—○ coexists</span>
          </div>
        )}
      </div>

      {/* Full-Height Right Contextual Inspector */}
      {showInspector && (
        <GraphInspector
          selectedNodeId={selectedNodeId}
          selectedEdge={selectedEdge}
          claimsById={claimsById}
          onSelectClaim={(id) => {
            setSelectedNodeId(id);
            setSelectedEdge(null);
            if (mode !== 'galaxy3d') setMode('memory');
          }}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
};

export const ExplorerView: React.FC<ExplorerViewProps> = (props) => (
  <ReactFlowProvider>
    <ExplorerInner {...props} />
  </ReactFlowProvider>
);
