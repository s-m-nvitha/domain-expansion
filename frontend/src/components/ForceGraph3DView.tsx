import React, { useEffect, useMemo, useRef, useState } from 'react';
import ForceGraph3D, { type ForceGraph3DInstance, type LinkObject, type NodeObject } from '3d-force-graph';
import * as THREE from 'three';
import SpriteText from 'three-spritetext';
import type { GraphEdge, GraphResponse } from '../types';

interface ForceGraph3DViewProps {
  graph: GraphResponse;
  selectedNodeId: string | null;
  selectedEdgeId?: string | null;
  fitNonce?: number;
  onSelectNode: (claimId: string) => void;
  onSelectEdge: (edge: GraphEdge) => void;
}

interface FGNode extends NodeObject {
  id: string;
  label: string;
  entityName: string;
  color: string;
  status: string;
  val: number;
}

const BRIGHT_ENTITY_PALETTE = [
  '#34d399', // vivid emerald
  '#fbbf24', // vivid gold amber
  '#60a5fa', // vivid sky blue
  '#c084fc', // vivid violet
  '#fb7185', // vivid coral rose
  '#22d3ee', // vivid cyan
  '#fb923c', // vivid tangerine
  '#a3e635', // vivid lime
  '#f472b6', // vivid pink
  '#7dd3fc', // vivid ice blue
];

interface FGLink extends LinkObject<FGNode> {
  id: string;
  source: string | FGNode;
  target: string | FGNode;
  relation_type: string;
  label: string;
  isInternal: boolean;
  rawEdge?: GraphEdge;
}

function frameGraphClosely(
  fg: ForceGraph3DInstance<FGNode, FGLink>,
  nodes: FGNode[],
  durationMs: number
): void {
  if (!nodes.length) return;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const n of nodes) {
    const x = n.x ?? 0;
    const y = n.y ?? 0;
    const z = n.z ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;

  const cam = fg.camera() as THREE.PerspectiveCamera;
  const pos = fg.cameraPosition();

  // Preserve user's current orbit direction around graph center (fallback to subtle front-angle)
  let dx = (pos.x || 0) - cx;
  let dy = (pos.y || 0) - cy;
  let dz = (pos.z || 0) - cz;
  const len = Math.hypot(dx, dy, dz);
  if (len > 0.001) {
    dx /= len;
    dy /= len;
    dz /= len;
  } else {
    dx = 0.16;
    dy = 0.12;
    dz = 0.98;
  }

  // Forward points from camera -> center (-dir); build orthonormal basis (right, up)
  const fx = -dx;
  const fy = -dy;
  const fz = -dz;
  let rx = -fz; // cross(forward, (0,1,0)) = (-fz, 0, fx)
  let ry = 0;
  let rz = fx;
  const rLen = Math.hypot(rx, ry, rz);
  if (rLen > 0.001) {
    rx /= rLen;
    rz /= rLen;
  } else {
    rx = 1;
    ry = 0;
    rz = 0;
  }
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const vFov = ((cam.fov || 45) * Math.PI) / 180;
  const tanV = Math.tan(vFov / 2);
  const tanH = tanV * (cam.aspect || 1.5);
  const fillRatio = 0.90;
  const nodePad = 6;

  let requiredDist = 80;
  for (const n of nodes) {
    const lx = (n.x ?? 0) - cx;
    const ly = (n.y ?? 0) - cy;
    const lz = (n.z ?? 0) - cz;
    const projRight = Math.abs(lx * rx + ly * ry + lz * rz);
    const projUp = Math.abs(lx * ux + ly * uy + lz * uz);
    const alongCamDir = lx * dx + ly * dy + lz * dz;
    const d =
      Math.max(
        (projUp + nodePad) / (tanV * fillRatio),
        (projRight + nodePad) / (tanH * fillRatio)
      ) + alongCamDir;
    if (d > requiredDist) requiredDist = d;
  }

  fg.cameraPosition(
    {
      x: cx + dx * requiredDist,
      y: cy + dy * requiredDist,
      z: cz + dz * requiredDist,
    },
    { x: cx, y: cy, z: cz },
    durationMs
  );
}

function hasWebGL(): boolean {
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'));
  } catch {
    return false;
  }
}

export const ForceGraph3DView: React.FC<ForceGraph3DViewProps> = ({
  graph,
  fitNonce = 0,
  onSelectNode,
  onSelectEdge,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraph3DInstance<FGNode, FGLink> | null>(null);
  const nodesRef = useRef<FGNode[]>([]);
  const userInteractedRef = useRef<boolean>(false);
  const [webglReady, setWebglReady] = useState<boolean>(true);
  const [showLabels, setShowLabels] = useState<boolean>(true);

  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectEdgeRef = useRef(onSelectEdge);
  onSelectNodeRef.current = onSelectNode;
  onSelectEdgeRef.current = onSelectEdge;

  const graphData = useMemo(() => {
    const claimNodes = graph.nodes.filter((n) => n.kind === 'claim');
    const nodes: FGNode[] = [];
    const nodeById = new Map<string, FGNode>();
    const claimsByEntity = new Map<string, FGNode[]>();

    const uniqueEnts = Array.from(new Set(claimNodes.map((n) => String(n.data.entity_name || 'General')))).sort();
    const colorByEntity = new Map(uniqueEnts.map((e, i) => [e, BRIGHT_ENTITY_PALETTE[i % BRIGHT_ENTITY_PALETTE.length]]));

    for (const n of claimNodes) {
      const entName = String(n.data.entity_name || 'General');
      const st = String(n.data.status || 'current');
      const nodeObj: FGNode = {
        id: n.id,
        label: String(n.data.value || n.label || n.id),
        entityName: entName,
        color: colorByEntity.get(entName) || '#34d399',
        status: st,
        val: st === 'current' ? 1.6 : 1.0,
      };
      nodes.push(nodeObj);
      nodeById.set(nodeObj.id, nodeObj);
      if (!claimsByEntity.has(entName)) claimsByEntity.set(entName, []);
      claimsByEntity.get(entName)!.push(nodeObj);
    }

    const links: FGLink[] = [];
    const seen = new Set<string>();
    const keyOf = (a: string, b: string) => (a < b ? `${a}::${b}` : `${b}::${a}`);

    // Real semantic relations from memory store
    for (const e of graph.edges) {
      const src = nodeById.get(e.source);
      const tgt = nodeById.get(e.target);
      if (!src || !tgt) continue;
      seen.add(keyOf(e.source, e.target));
      links.push({
        id: e.id,
        source: e.source,
        target: e.target,
        relation_type: e.relation_type,
        label: e.label || e.relation_type.toLowerCase().replace(/_/g, ' '),
        isInternal: src.entityName === tgt.entityName,
        rawEdge: e,
      });
    }

    // Clean polygonal ring + hub tie inside each entity (airy geometric shape, zero hairballs)
    for (const list of claimsByEntity.values()) {
      const m = list.length;
      if (m < 2) continue;
      for (let i = 0; i < m; i++) {
        const nextIdx = (i + 1) % m;
        if (m === 2 && i === 1) continue;
        const a = list[i];
        const b = list[nextIdx];
        const k = keyOf(a.id, b.id);
        if (!seen.has(k)) {
          seen.add(k);
          links.push({
            id: `tie-${a.id}-${b.id}`,
            source: a.id,
            target: b.id,
            relation_type: 'ENTITY_CLUSTER',
            label: a.entityName,
            isInternal: true,
          });
        }
        // Star tie to anchor node for 4+ node clusters
        if (m >= 4 && i >= 2) {
          const hk = keyOf(list[0].id, a.id);
          if (!seen.has(hk)) {
            seen.add(hk);
            links.push({
              id: `hubtie-${list[0].id}-${a.id}`,
              source: list[0].id,
              target: a.id,
              relation_type: 'ENTITY_CLUSTER',
              label: a.entityName,
              isInternal: true,
            });
          }
        }
      }
    }

    // Semantic domain connections across entities (instead of an arbitrary list snake)
    const semanticHubPairs: [string, string][] = [
      ['Asha Rao', 'Project Kestrel'],
      ['Asha Rao', 'Backend Projects'],
      ['Asha Rao', 'User'],
      ['Asha Rao', 'Priya'],
      ['Project Kestrel', 'Client Demo'],
      ['Project Kestrel', 'Marketing Email'],
      ['Project Kestrel', 'Primary Project'],
      ['Project Kestrel', 'Priya'],
      ['Backend Projects', 'New Backend'],
      ['Backend Projects', 'Frontend App'],
    ];

    const addCrossBridge = (entA: string, entB: string) => {
      const listA = claimsByEntity.get(entA);
      const listB = claimsByEntity.get(entB);
      if (!listA?.length || !listB?.length) return;
      const alreadyLinked = links.some(
        (l) =>
          (listA.some((a) => a.id === l.source) && listB.some((b) => b.id === l.target)) ||
          (listB.some((b) => b.id === l.source) && listA.some((a) => a.id === l.target))
      );
      if (alreadyLinked) return;
      const a = listA[listA.length - 1];
      const b = listB[0];
      const k = keyOf(a.id, b.id);
      if (seen.has(k)) return;
      seen.add(k);
      links.push({
        id: `bridge-${a.id}-${b.id}`,
        source: a.id,
        target: b.id,
        relation_type: 'CONTEXT_BRIDGE',
        label: `${a.entityName} ↔ ${b.entityName}`,
        isInternal: false,
      });
    };

    for (const [ea, eb] of semanticHubPairs) {
      addCrossBridge(ea, eb);
    }

    // Ensure any custom user-added entity attaches cleanly to the main graph component
    const rootEnt = claimsByEntity.has('Asha Rao') ? 'Asha Rao' : Array.from(claimsByEntity.keys())[0];
    if (rootEnt) {
      for (const entName of claimsByEntity.keys()) {
        if (entName === rootEnt) continue;
        const listE = claimsByEntity.get(entName)!;
        const hasAnyCross = links.some(
          (l) =>
            !l.isInternal &&
            (listE.some((n) => n.id === l.source || n.id === l.target))
        );
        if (!hasAnyCross) {
          addCrossBridge(rootEnt, entName);
        }
      }
    }

    return { nodes, links };
  }, [graph]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!hasWebGL()) {
      setWebglReady(false);
      return;
    }

    let instance: ForceGraph3DInstance<FGNode, FGLink>;
    try {
      // Exact vasturiano click-to-focus defaults: #000011, 1px THREE.Line threads (no linkWidth!), smooth bloom entrance
      instance = ((new ForceGraph3D(el) as unknown) as ForceGraph3DInstance<FGNode, FGLink>)
        .backgroundColor('#000011')
        .showNavInfo(true)
        .width(el.clientWidth || 800)
        .height(el.clientHeight || 520)
        .nodeRelSize(3.4)
        .nodeOpacity(0.94)
        .nodeColor((node) => node.color)
        .nodeLabel((node) => `${node.entityName}: ${node.label}`)
        .linkColor(() => '#f1f5f9')
        .linkOpacity(0.46)
        .linkLabel((link) => (link.rawEdge ? link.label : ''))
        .lights([
          new THREE.AmbientLight(0xffffff, 1.45),
          (() => {
            const dir = new THREE.DirectionalLight(0xffffff, 1.15);
            dir.position.set(120, 160, 140);
            return dir;
          })(),
        ])
        .onNodeHover((node) => {
          el.style.cursor = node ? 'pointer' : 'grab';
        })
        .onLinkHover((link) => {
          el.style.cursor = link && link.rawEdge ? 'pointer' : 'grab';
        })
        .onNodeClick((node) => {
          userInteractedRef.current = true;
          // Exact vasturiano click-to-focus fly-to (brought cleanly closer)
          const nx = node.x || 0;
          const ny = node.y || 0;
          const nz = node.z || 0;
          const distance = 36;
          const hyp = Math.hypot(nx, ny, nz);
          const distRatio = hyp > 0.001 ? 1 + distance / hyp : 1;
          instance.cameraPosition(
            hyp > 0.001 ? { x: nx * distRatio, y: ny * distRatio, z: nz * distRatio } : { x: 0, y: 0, z: distance },
            { x: nx, y: ny, z: nz },
            2200
          );
          onSelectNodeRef.current(node.id);
        })
        .onLinkClick((link) => {
          if (link.rawEdge) {
            onSelectEdgeRef.current(link.rawEdge);
          }
        });

      // Balanced intra-entity webs + cohesive semantic cross-links
      const linkForce = (instance as any).d3Force('link');
      if (linkForce && typeof linkForce.distance === 'function') {
        linkForce.distance((l: FGLink) => (l.isInternal ? 34 : 68));
      }
      if (linkForce && typeof linkForce.strength === 'function') {
        linkForce.strength((l: FGLink) => (l.isInternal ? 0.9 : 0.48));
      }
      const chargeForce = (instance as any).d3Force('charge');
      if (chargeForce && typeof chargeForce.strength === 'function') {
        chargeForce.strength(-96);
      }
    } catch {
      setWebglReady(false);
      return;
    }

    fgRef.current = instance;

    const markInteracted = () => {
      userInteractedRef.current = true;
    };
    el.addEventListener('pointerdown', markInteracted);
    el.addEventListener('wheel', markInteracted, { passive: true });

    const ro = new ResizeObserver(() => {
      if (!containerRef.current || !fgRef.current) return;
      fgRef.current.width(containerRef.current.clientWidth || 800);
      fgRef.current.height(containerRef.current.clientHeight || 520);
    });
    ro.observe(el);

    return () => {
      el.removeEventListener('pointerdown', markInteracted);
      el.removeEventListener('wheel', markInteracted);
      ro.disconnect();
      try {
        instance._destructor();
      } catch {
        // Ignore cleanup errors
      }
      fgRef.current = null;
    };
  }, []);

  useEffect(() => {
    const fg = fgRef.current;
    nodesRef.current = graphData.nodes;
    if (!fg) return;
    userInteractedRef.current = false;
    fg.graphData(graphData);
    const t = setTimeout(() => {
      if (!userInteractedRef.current && fgRef.current) {
        frameGraphClosely(fgRef.current, graphData.nodes, 650);
      }
    }, 450);
    return () => clearTimeout(t);
  }, [graphData]);

  useEffect(() => {
    if (fitNonce > 0 && fgRef.current) {
      userInteractedRef.current = false;
      frameGraphClosely(fgRef.current, nodesRef.current, 600);
    }
  }, [fitNonce]);

  // Default ON crisp borderless labels on every node equally
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;

    if (!showLabels) {
      fg.nodeThreeObject(undefined as unknown as () => THREE.Object3D).nodeThreeObjectExtend(false);
      return;
    }

    fg
      .nodeThreeObjectExtend(true)
      .nodeThreeObject((node) => {
        const shortTxt = node.label.length > 20 ? `${node.label.slice(0, 18)}…` : node.label;
        const sprite = new SpriteText(shortTxt, 3.0, '#ffffff');
        sprite.fontFace = 'Inter, Segoe UI, sans-serif';
        sprite.fontWeight = '600';
        sprite.fontSize = 110;
        sprite.strokeWidth = 0.7;
        sprite.strokeColor = 'rgba(0, 0, 17, 0.94)';
        sprite.position.set(0, node.val > 1.2 ? 6.4 : 5.5, 0);
        return sprite;
      });
  }, [showLabels, graphData]);

  if (!webglReady) {
    return (
      <div className="dot-grid" style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>
        <div className="panel" style={{ padding: 18, maxWidth: 420, textAlign: 'center' }}>
          <div className="display-font" style={{ fontSize: 17, fontWeight: 600, marginBottom: 6 }}>WebGL 3D Unavailable</div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            This browser environment does not expose WebGL. Use 1 Mesh, 2 Cluster, or 3 Memory for full graph exploration.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: '#000011' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      {/* Top-Left Non-Overlapping Labels Toggle (ON by default) */}
      <button
        className="btn mono"
        style={{
          position: 'absolute',
          left: 14,
          top: 12,
          zIndex: 5,
          padding: '4px 9px',
          fontSize: 10.5,
          background: 'rgba(0, 0, 17, 0.85)',
          borderColor: showLabels ? 'var(--accent-mint)' : 'var(--border-hairline)',
          color: showLabels ? 'var(--accent-mint)' : 'var(--text-secondary)',
          borderRadius: 2,
        }}
        onClick={() => setShowLabels((v) => !v)}
        title="Toggle small non-overlapping node labels"
      >
        {showLabels ? 'Labels: ON' : 'Labels: OFF'}
      </button>
    </div>
  );
};
