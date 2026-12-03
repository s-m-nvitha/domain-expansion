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
import { DepthView3D } from '../components/DepthView3D';

interface ExplorerViewProps {
  initialClaimId?: string | null;
  onNavigate: (tab: TabId) => void;
}

type ExplorerMode = 'mesh' | 'cluster' | 'memory' | 'relationship';

/* --- Custom Nodes matching all 4 visual references --- */

const ClusterNode: React.FC<NodeProps> = ({ data, selected }) => {
  const d = data as any;
  const dots: any[] = d.dots || [];
  const internalEdges: { source: string; target: string; relation_type: string }[] = d.internal_edges || [];
  const showLabels = Boolean(d.showLabels);
  const size = Math.max(150, Math.min(255, 130 + dots.length * 10));
  const center = size / 2;

  const pts = dots.slice(0, 28).map((dot, i) => {
    const angle = i * 2.3999632 + 0.55;
    const r = Math.sqrt((i + 0.7) / Math.max(dots.length, 6)) * (size * 0.37);
    return {
      ...dot,
      x: center + Math.cos(angle) * r,
      y: center + Math.sin(angle) * r,
    };
  });
  const ptById = new Map(pts.map((p) => [p.id, p]));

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
                {showLabels && (
                  <text
                    x={p.x + 6}
                    y={p.y + 3}
                    fill="#c8ced9"
                    fontSize="8.5"
                    fontFamily="JetBrains Mono"
                    style={{ pointerEvents: 'none' }}
                  >
                    {String(p.value || '').slice(0, 18)}
                  </text>
                )}
              </g>
            );
          })}

          {d.conflict_count > 0 && conflictPt && (
            <g style={{ pointerEvents: 'none' }}>
              <line x1={conflictPt.x} y1={conflictPt.y} x2={conflictPt.x - 42} y2={-24} stroke="#e56b7a" strokeWidth={1.1} />
              <rect x={conflictPt.x - 165} y={-42} width={175} height={20} rx={2} fill="#111317" stroke="#e56b7a" strokeWidth={1} />
              <text x={conflictPt.x - 157} y={-28.5} fill="#f2a0aa" fontSize="9.5" fontFamily="JetBrains Mono">
                {d.conflict_count} open conflict in {d.cluster_name}
              </text>
            </g>
          )}

          {(d.warning_count > 0 || depEdge) && depPt && (
            <g style={{ pointerEvents: 'none' }}>
              <line x1={depPt.x} y1={depPt.y} x2={size + 36} y2={-18} stroke="#7aa2f7" strokeWidth={1.1} />
              <rect x={size + 12} y={-36} width={168} height={20} rx={2} fill="#111317" stroke="#7aa2f7" strokeWidth={1} />
              <text x={size + 20} y={-22.5} fill="#9ec0ff" fontSize="9.5" fontFamily="JetBrains Mono">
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
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d');
  const [depthInspectorOpen, setDepthInspectorOpen] = useState<boolean>(false);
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

  const backendZoomLevel: 'mesh' | 'cluster' | 'memory' =
    viewMode === '3d' || mode === 'relationship' ? 'memory' : mode;

  useEffect(() => {
    if (initialClaimId) {
      setMode('memory');
      setViewMode('2d');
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
    if (mode === 'relationship' && !selectedEdge && graphQ.data?.edges?.length) {
      const preferred =
        graphQ.data.edges.find((e) => e.data?.decision_id === 'D-0131') ||
        graphQ.data.edges.find((e) => e.relation_type === 'REPLACED_BY') ||
        graphQ.data.edges[0];
      if (preferred) {
        setSelectedEdge(preferred);
        setSelectedNodeId(null);
      }
    } else if (mode === 'memory' && !selectedNodeId && !selectedEdge && graphQ.data?.nodes?.length) {
      const preferred =
        graphQ.data.nodes.find((n) => n.id === 'M-0188') ||
        graphQ.data.nodes.find((n) => n.kind === 'claim');
      if (preferred) setSelectedNodeId(preferred.id);
    }
  }, [mode, graphQ.data, selectedEdge, selectedNodeId]);

  useEffect(() => {
    if (!graphQ.data) return;
    const showDotLabels = zoomPct >= 85;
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
  }, [graphQ.data, selectedNodeId, selectedClusterId, selectedClusterItem, zoomPct >= 85, dragTool, setNodes]);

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
        type: e.relation_type === 'HAS_ATTRIBUTE' ? 'straight' : 'default',
        label: e.label || undefined,
        animated: !isMesh && e.relation_type === 'DEPENDS_ON' && Boolean(e.data?.flagged),
        style: {
          stroke: isSelected ? '#ffffff' : isMesh ? 'rgba(180, 190, 210, 0.28)' : e.relation_type === 'HAS_ATTRIBUTE' ? 'rgba(180, 190, 210, 0.28)' : col,
          strokeWidth: isSelected ? 3 : isMesh ? 1 : e.relation_type === 'HAS_ATTRIBUTE' ? 1 : 1.8,
          strokeDasharray: dashed ? '5 4' : undefined,
        },
        labelStyle: { fill: '#eceef2', fontSize: 10, fontFamily: 'JetBrains Mono' },
        labelBgStyle: { fill: '#121417', stroke: isSelected ? '#ffffff' : col, strokeWidth: isSelected ? 1.2 : 0.7 },
        markerEnd:
          !isMesh && e.relation_type !== 'HAS_ATTRIBUTE'
            ? { type: MarkerType.ArrowClosed, color: isSelected ? '#ffffff' : col, width: 14, height: 14 }
            : undefined,
        data: e.data,
      };
    });
  }, [graphQ.data, selectedEdge, backendZoomLevel]);

  useEffect(() => {
    if (viewMode !== '2d' || !graphQ.data?.nodes?.length) return;
    const t = setTimeout(() => {
      fitView({ padding: 0.14, duration: 240 });
    }, 60);
    return () => clearTimeout(t);
  }, [backendZoomLevel, viewMode, entityFilter, clusterFilter, contextFilter, effectiveStatus, relationFilter, graphQ.data?.nodes?.length, fitView]);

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
    setViewMode('2d');
    setDepthInspectorOpen(false);
    setMode(next);
    if (next === 'mesh' || next === 'cluster') {
      setSelectedEdge(null);
    } else if (next === 'memory') {
      setSelectedEdge(null);
      if (!selectedNodeId) setSelectedNodeId('M-0188');
    } else if (next === 'relationship') {
      setSelectedNodeId(null);
      setSelectedEdge(null);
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
  const showInspector =
    (viewMode === '2d' && (mode === 'memory' || mode === 'relationship')) ||
    (viewMode === '3d' && depthInspectorOpen);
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

        {/* Diagram Canvas Container (with Mesh/Cluster/Memory/Relationship box INSIDE the diagram!) */}
        <div
          className="panel dot-grid"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') { e.preventDefault(); panBy(0, 90); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); panBy(0, -90); }
            else if (e.key === 'ArrowLeft') { e.preventDefault(); panBy(90, 0); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); panBy(-90, 0); }
          }}
          style={{ flex: 1, position: 'relative', overflow: 'hidden', borderRadius: 2, outline: 'none' }}
        >
          {/* Top-Left Context / Hint Overlay Inside Diagram (2D modes) */}
          {viewMode === '2d' && (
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
                pointerEvents: 'auto',
              }}
            >
              {mode === 'cluster' ? (
                <div className="panel" style={{ padding: '5px 10px', fontSize: 11, background: 'rgba(14, 16, 19, 0.92)', borderRadius: 2, color: 'var(--text-secondary)' }}>
                  All › {clusterFilter || (entityFilter ? entities.find((e) => e.id === entityFilter)?.name : 'All Entities & Attribute Hubs')}
                </div>
              ) : (
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', background: 'rgba(11, 12, 14, 0.72)', padding: '3px 7px', borderRadius: 2 }}>
                  {mode === 'mesh' && `${nodes.length} clusters · ${graphQ.data?.stats?.total ?? 0} claims · labels appear as you zoom in`}
                  {mode === 'memory' && `memory versions & provenance · click any node or edge to inspect`}
                  {mode === 'relationship' && `relationship mode · click any edge to inspect why it exists`}
                </div>
              )}

              {mode === 'mesh' && selectedClusterNode && (
                <button
                  className="btn mono"
                  style={{ padding: '3px 9px', fontSize: 10.5, borderColor: 'var(--accent-mint)', color: 'var(--accent-mint)' }}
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
                  style={{ padding: '3px 9px', fontSize: 10.5, borderColor: 'var(--accent-mint)', color: 'var(--accent-mint)' }}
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

          {/* Top-Right Inside-Diagram Mode Switcher (Mesh | Cluster | Memory | Relationship | % + 3D + Pan/Move) */}
          <div
            style={{
              position: 'absolute',
              right: 14,
              top: 12,
              zIndex: 10,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <div className="panel" style={{ display: 'flex', padding: 2, gap: 2, alignItems: 'center', background: 'rgba(14, 16, 19, 0.94)', borderRadius: 2 }}>
                {(
                  [
                    { id: 'mesh', label: 'Mesh' },
                    { id: 'cluster', label: 'Cluster' },
                    { id: 'memory', label: 'Memory' },
                    { id: 'relationship', label: 'Relationship' },
                  ] as const
                ).map((opt) => {
                  const active = viewMode === '2d' && mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      className="btn"
                      style={{
                        padding: '4px 10px',
                        fontSize: 11,
                        border: 'none',
                        borderRadius: 2,
                        background: active ? 'var(--text-primary)' : 'transparent',
                        color: active ? '#0b0c0e' : 'var(--text-secondary)',
                        fontWeight: active ? 600 : 400,
                      }}
                      onClick={() => switchMode(opt.id)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', padding: '0 8px', borderLeft: '1px solid var(--border-hairline)' }}>
                  {zoomPct}%
                </span>
              </div>

              <div className="panel" style={{ display: 'flex', padding: 2, gap: 2, alignItems: 'center', background: 'rgba(14, 16, 19, 0.94)', borderRadius: 2 }}>
                <button
                  className="btn mono"
                  style={{
                    padding: '4px 10px',
                    fontSize: 11,
                    border: 'none',
                    borderRadius: 2,
                    background: viewMode === '2d' ? 'rgba(236, 238, 242, 0.12)' : 'transparent',
                    color: viewMode === '2d' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                  onClick={() => {
                    setViewMode('2d');
                    setDepthInspectorOpen(false);
                  }}
                >
                  2D map
                </button>
                <button
                  className="btn mono"
                  style={{
                    padding: '4px 12px',
                    fontSize: 11,
                    border: 'none',
                    borderRadius: 2,
                    background: viewMode === '3d' ? '#eceef2' : 'transparent',
                    color: viewMode === '3d' ? '#0b0c0e' : 'var(--text-secondary)',
                    fontWeight: viewMode === '3d' ? 600 : 400,
                  }}
                  onClick={() => {
                    setViewMode((v) => {
                      const next = v === '3d' ? '2d' : '3d';
                      if (next === '2d') setDepthInspectorOpen(false);
                      return next;
                    });
                  }}
                >
                  Depth
                </button>
              </div>
              {viewMode === '3d' && depthInspectorOpen && (
                <button
                  className="btn mono"
                  style={{ padding: '4px 8px', fontSize: 10.5, background: 'rgba(14, 16, 19, 0.94)', borderRadius: 2 }}
                  onClick={() => setDepthInspectorOpen(false)}
                >
                  Hide panel
                </button>
              )}
            </div>

            {/* Compact Pan / Move Nodes + Fit controls inside diagram */}
            {viewMode === '2d' && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <div className="panel" style={{ display: 'flex', padding: 2, gap: 2, background: 'rgba(14, 16, 19, 0.92)', borderRadius: 2 }}>
                  <button
                    className="btn mono"
                    style={{
                      padding: '2px 7px',
                      fontSize: 10,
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
                      padding: '2px 7px',
                      fontSize: 10,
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
                  style={{ padding: '3px 8px', fontSize: 10, background: 'rgba(14, 16, 19, 0.92)', borderRadius: 2 }}
                  onClick={() => fitView({ padding: 0.14, duration: 240 })}
                >
                  Fit
                </button>
              </div>
            )}
          </div>

          {viewMode === '3d' ? (
            <DepthView3D
              graph={graphQ.data || { zoom_level: 'memory', nodes: [], edges: [], stats: {} }}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdge?.id || null}
              hasActiveFilter={Boolean(entityFilter || clusterFilter || relationFilter !== 'all' || statusFilter !== 'all' || contextFilter !== 'all')}
              onSelectNode={(id) => {
                setSelectedNodeId(id);
                setSelectedEdge(null);
                setDepthInspectorOpen(true);
              }}
              onSelectEdge={(edge) => {
                setSelectedEdge(edge);
                setSelectedNodeId(null);
                setDepthInspectorOpen(true);
              }}
            />
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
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
                setMode('relationship');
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
          )}

          {/* Directional Pan Pad */}
          {viewMode === '2d' && (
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
          )}

          {/* Legend inside Mesh / Cluster / Depth */}
          {((viewMode === '2d' && (mode === 'mesh' || mode === 'cluster')) || viewMode === '3d') && (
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
        </div>

        {/* Sleek Linked Timeline Strip (in 2D Memory & Relationship modes) */}
        {viewMode === '2d' && (mode === 'memory' || mode === 'relationship') && linkedTimeline.length > 0 && (
          <div className="panel" style={{ padding: '10px 14px', borderRadius: 2 }}>
            <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 8 }}>
              LINKED TIMELINE · follows the selection ({linkedTimeline[0].entity_name} · {linkedTimeline[0].attribute})
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4 }}>
              {linkedTimeline.map((c) => {
                const isEdgeEnd = selectedEdge?.source === c.id || selectedEdge?.target === c.id;
                const isNodeSel = c.id === selectedNodeId;
                const barColor =
                  mode === 'relationship' && isEdgeEnd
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
                    <div style={{ height: 4, background: barColor, borderRadius: 1, opacity: c.status === 'superseded' && !(mode === 'relationship' && isEdgeEnd) ? 0.45 : 1 }} />
                    <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', marginTop: 4, textAlign: 'left' }}>
                      {c.valid_from || '?'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Bottom Legend Bar under Linked Timeline in 2D Memory & Relationship modes */}
        {viewMode === '2d' && (mode === 'memory' || mode === 'relationship') && (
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
            if (viewMode === '2d') setMode('memory');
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
