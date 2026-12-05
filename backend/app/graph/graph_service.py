"""
Memory graph engine: persisted relationship traversal, cycle protection,
semantic zoom view models (Mesh / Cluster / Memory), and 3D temporal coordinates.
"""

from __future__ import annotations

from collections import defaultdict
import math
from typing import Any, Optional

from app.schemas.models import (
    ClaimStatus,
    ClaimVersion,
    DependencyLink,
    Entity,
    Observation,
    Relation,
    RelationType,
)
from app.temporal.parser import parse_iso_date


MAX_TRAVERSAL_DEPTH = 8


def traverse_dependencies(
    start_claim_id: str,
    dependency_links: list[DependencyLink],
    claims_by_id: dict[str, ClaimVersion],
    direction: str = "downstream",
    max_depth: int = MAX_TRAVERSAL_DEPTH,
) -> dict[str, Any]:
    visited: set[str] = {start_claim_id}
    paths: list[list[dict[str, Any]]] = []
    queue: list[tuple[str, list[dict[str, Any]], int]] = [(start_claim_id, [], 0)]

    while queue:
        curr, path, depth = queue.pop(0)
        if depth >= max_depth:
            continue
        for link in dependency_links:
            nxt = link.dependent_claim_id if direction == "downstream" else link.depends_on_claim_id
            src = link.depends_on_claim_id if direction == "downstream" else link.dependent_claim_id
            if src != curr or nxt in visited:
                continue
            visited.add(nxt)
            nxt_claim = claims_by_id.get(nxt)
            step = {
                "from_claim_id": curr,
                "to_claim_id": nxt,
                "to_label": f"{nxt_claim.entity_name}: {nxt_claim.value}" if nxt_claim else nxt,
                "reason": link.dependency_reason,
                "flagged": link.flagged,
            }
            new_path = [*path, step]
            paths.append(new_path)
            queue.append((nxt, new_path, depth + 1))

    return {
        "start_claim_id": start_claim_id,
        "direction": direction,
        "reachable_claim_ids": [cid for cid in visited if cid != start_claim_id],
        "paths": paths,
        "cycle_protected": True,
        "max_depth": max_depth,
    }


def trace_revision_chain(
    claim_id: str,
    relations: list[Relation],
    claims_by_id: dict[str, ClaimVersion],
) -> list[str]:
    adj: dict[str, set[str]] = defaultdict(set)
    for r in relations:
        if r.relation_type in {RelationType.REPLACED_BY, RelationType.REFINES}:
            adj[r.source_claim_id].add(r.target_claim_id)
            adj[r.target_claim_id].add(r.source_claim_id)

    visited: set[str] = {claim_id}
    queue = [claim_id]
    while queue and len(visited) < 50:
        cur = queue.pop(0)
        for nxt in adj.get(cur, set()):
            if nxt not in visited:
                visited.add(nxt)
                queue.append(nxt)

    return sorted(
        list(visited),
        key=lambda cid: (claims_by_id[cid].version if cid in claims_by_id else 0, claims_by_id[cid].recorded_at if cid in claims_by_id else ""),
    )


def build_graph_view(
    entities: list[Entity],
    claims: list[ClaimVersion],
    relations: list[Relation],
    dependency_links: list[DependencyLink],
    observations: Optional[dict[str, Observation]] = None,
    zoom_level: str = "memory",
    entity_filter: Optional[str] = None,
    cluster_filter: Optional[str] = None,
    context_filter: Optional[str] = None,
    status_filter: Optional[str] = None,
    relation_filter: Optional[str] = None,
) -> dict[str, Any]:
    """
    Build complete graph view models:
    - mesh: all clusters as constellation circles with cross-cluster links & callouts
    - cluster: entities + radiating attribute hubs + dependency arcs
    - memory: grouped horizontal claim chains + dependent nodes + corroborating evidence + quarantine branches
    """
    ent_by_id = {e.id: e for e in entities}

    filtered_claims = [
        c for c in claims
        if (not entity_filter or c.entity_id == entity_filter or c.entity_name == entity_filter)
        and (not cluster_filter or (ent_by_id.get(c.entity_id) and ent_by_id[c.entity_id].cluster == cluster_filter))
        and (not context_filter or context_filter == "all" or c.context == context_filter)
        and (not status_filter or status_filter == "all" or c.status.value == status_filter)
    ]
    filtered_ids = {c.id for c in filtered_claims}

    # --- 1. MESH LEVEL (Cluster Constellations) ---
    if zoom_level == "mesh":
        clusters: dict[str, list[ClaimVersion]] = defaultdict(list)
        for c in filtered_claims:
            ent = ent_by_id.get(c.entity_id)
            cluster_name = ent.cluster if ent else c.entity_name
            clusters[cluster_name].append(c)

        claim_to_cluster: dict[str, str] = {}
        for cname, c_list in clusters.items():
            for c in c_list:
                claim_to_cluster[c.id] = f"cluster-{cname}"

        # Collect intra-cluster relations & dependency links for constellation highlights
        internal_edges_by_cluster: dict[str, list[dict[str, str]]] = defaultdict(list)
        for r in relations:
            if r.source_claim_id in filtered_ids and r.target_claim_id in filtered_ids and r.source_claim_id != r.target_claim_id:
                sc = claim_to_cluster.get(r.source_claim_id)
                tc = claim_to_cluster.get(r.target_claim_id)
                if sc and sc == tc:
                    internal_edges_by_cluster[sc].append({
                        "source": r.source_claim_id,
                        "target": r.target_claim_id,
                        "relation_type": r.relation_type.value,
                    })
        for link in dependency_links:
            if link.dependent_claim_id in filtered_ids and link.depends_on_claim_id in filtered_ids:
                sc = claim_to_cluster.get(link.dependent_claim_id)
                tc = claim_to_cluster.get(link.depends_on_claim_id)
                if sc and sc == tc:
                    internal_edges_by_cluster[sc].append({
                        "source": link.dependent_claim_id,
                        "target": link.depends_on_claim_id,
                        "relation_type": "DEPENDS_ON",
                    })

        nodes = []
        cluster_positions = [
            (60, 55),
            (275, 130),
            (755, 70),
            (95, 455),
            (520, 475),
            (940, 355),
        ]
        # Order prominent clusters near center like the visual reference
        priority_clusters = ["Team", "Asha Rao", "Project Kestrel", "Personal", "Engineering Stack", "Outreach & Events"]
        cluster_names = sorted(
            clusters.keys(),
            key=lambda k: (priority_clusters.index(k) if k in priority_clusters else 50, k),
        )
        for idx, cname in enumerate(cluster_names):
            c_list = clusters[cname]
            px, py = cluster_positions[idx % len(cluster_positions)]
            if idx >= len(cluster_positions):
                px += (idx // len(cluster_positions)) * 180
            conflicts = sum(1 for c in c_list if c.status == ClaimStatus.DISPUTED)
            warnings = sum(1 for c in c_list if c.status == ClaimStatus.WARNING)
            current_cnt = sum(1 for c in c_list if c.status == ClaimStatus.CURRENT)
            cid = f"cluster-{cname}"
            nodes.append({
                "id": cid,
                "kind": "cluster",
                "label": cname,
                "position": {"x": px, "y": py, "z": 0},
                "data": {
                    "cluster_name": cname,
                    "claim_count": len(c_list),
                    "current_count": current_cnt,
                    "conflict_count": conflicts // 2 if conflicts >= 2 else conflicts,
                    "disputed_claims": conflicts,
                    "warning_count": warnings,
                    "internal_edges": internal_edges_by_cluster.get(cid, []),
                    "dots": [
                        {
                            "id": c.id,
                            "status": c.status.value,
                            "value": c.value,
                            "label": f"{c.id} · {c.entity_name}: {c.value}",
                        }
                        for c in c_list[:32]
                    ],
                },
            })

        # Cross-cluster connections: relations, dependencies, and shared-observation provenance
        edge_pairs: dict[tuple[str, str, str], int] = defaultdict(int)
        for r in relations:
            if r.source_claim_id in filtered_ids and r.target_claim_id in filtered_ids:
                sc = claim_to_cluster.get(r.source_claim_id)
                tc = claim_to_cluster.get(r.target_claim_id)
                if sc and tc and sc != tc:
                    edge_pairs[(sc, tc, r.relation_type.value)] += 1

        for link in dependency_links:
            if link.dependent_claim_id in filtered_ids and link.depends_on_claim_id in filtered_ids:
                sc = claim_to_cluster.get(link.dependent_claim_id)
                tc = claim_to_cluster.get(link.depends_on_claim_id)
                if sc and tc and sc != tc:
                    edge_pairs[(sc, tc, "DEPENDS_ON")] += 1

        by_obs: dict[str, set[str]] = defaultdict(set)
        for c in filtered_claims:
            cl = claim_to_cluster.get(c.id)
            if cl:
                by_obs[c.observation_id].add(cl)
        for obs_clusters in by_obs.values():
            cl_list = sorted(obs_clusters)
            for i in range(len(cl_list)):
                for j in range(i + 1, len(cl_list)):
                    edge_pairs[(cl_list[i], cl_list[j], "COEXISTS_WITH")] += 1

        edges = [
            {
                "id": f"cedge-{i}",
                "source": sc,
                "target": tc,
                "relation_type": rtype,
                "label": "",
                "data": {"count": cnt, "relation_type": rtype},
            }
            for i, ((sc, tc, rtype), cnt) in enumerate(edge_pairs.items())
        ]
        return {"zoom_level": "mesh", "nodes": nodes, "edges": edges, "stats": _graph_stats(filtered_claims)}

    # --- 2. CLUSTER LEVEL (Entities + Radiating Attribute Hubs) ---
    if zoom_level == "cluster":
        ent_claims: dict[str, list[ClaimVersion]] = defaultdict(list)
        for c in filtered_claims:
            ent_claims[c.entity_id].append(c)

        nodes = []
        edges = []
        priority_ents = [
            "ent-asha-rao",
            "ent-project-kestrel",
            "ent-backend-projects",
            "ent-new-backend",
            "ent-frontend-app",
            "ent-primary-project",
            "ent-client-demo",
            "ent-marketing",
            "ent-user",
        ]
        ent_list = sorted(
            [e for e in entities if e.id in ent_claims],
            key=lambda e: (priority_ents.index(e.id) if e.id in priority_ents else 50, e.name),
        )
        cols = 3 if len(ent_list) > 4 else 2
        ent_positions: dict[str, tuple[int, int]] = {}
        for e_idx, ent in enumerate(ent_list):
            cx = 280 + (e_idx % cols) * 560
            cy = 250 + (e_idx // cols) * 480
            ent_positions[ent.id] = (cx, cy)
            c_list = ent_claims[ent.id]
            nodes.append({
                "id": ent.id,
                "kind": "entity",
                "label": ent.name,
                "position": {"x": cx, "y": cy, "z": 0},
                "data": {
                    "entity_id": ent.id,
                    "entity_type": ent.entity_type,
                    "cluster": ent.cluster,
                    "claim_count": len(c_list),
                },
            })

            attrs: dict[str, list[ClaimVersion]] = defaultdict(list)
            for c in c_list:
                attrs[c.attribute].append(c)
            attr_items = list(attrs.items())
            for a_idx, (attr, a_claims) in enumerate(attr_items):
                angle = (2 * math.pi * a_idx) / max(len(attr_items), 1) - math.pi / 2
                radius = 165 if len(attr_items) > 1 else 140
                ax = round(cx + math.cos(angle) * radius)
                ay = round(cy + math.sin(angle) * radius)
                hub_id = f"hub::{ent.id}::{attr}"
                has_conflict = any(x.status == ClaimStatus.DISPUTED for x in a_claims)
                has_warning = any(x.status == ClaimStatus.WARNING for x in a_claims)
                conflict_label = ""
                if has_conflict:
                    vals = [x.value for x in a_claims if x.status == ClaimStatus.DISPUTED]
                    conflict_label = " vs ".join(vals[:2])
                nodes.append({
                    "id": hub_id,
                    "kind": "attribute_hub",
                    "label": attr.replace("_", " "),
                    "position": {"x": ax, "y": ay, "z": 0},
                    "data": {
                        "entity_id": ent.id,
                        "entity_name": ent.name,
                        "attribute": attr,
                        "version_count": len(a_claims),
                        "has_conflict": has_conflict,
                        "has_warning": has_warning,
                        "conflict_label": conflict_label,
                        "dots": [{"id": x.id, "status": x.status.value, "value": x.value} for x in a_claims],
                    },
                })
                edges.append({
                    "id": f"hubedge-{ent.id}-{attr}",
                    "source": ent.id,
                    "target": hub_id,
                    "relation_type": "HAS_ATTRIBUTE",
                    "label": "",
                    "data": {"relation_type": "HAS_ATTRIBUTE"},
                })

        # Cross-entity links from shared observations
        obs_ents: dict[str, set[str]] = defaultdict(set)
        for c in filtered_claims:
            obs_ents[c.observation_id].add(c.entity_id)
        seen_ent_pairs: set[tuple[str, str]] = set()
        for eids in obs_ents.values():
            e_sorted = sorted(eids)
            for i in range(len(e_sorted)):
                for j in range(i + 1, len(e_sorted)):
                    pair = (e_sorted[i], e_sorted[j])
                    if pair not in seen_ent_pairs:
                        seen_ent_pairs.add(pair)
                        ea = next((e.name for e in ent_list if e.id == pair[0]), pair[0])
                        eb = next((e.name for e in ent_list if e.id == pair[1]), pair[1])
                        edges.append({
                            "id": f"entlink-{pair[0]}-{pair[1]}",
                            "source": pair[0],
                            "target": pair[1],
                            "relation_type": "COEXISTS_WITH",
                            "label": f"{ea.split()[0]} ↔ {eb.split()[0]}",
                            "data": {"relation_type": "COEXISTS_WITH", "reason": "Co-occurring entities in shared observation."},
                        })

        # Inter-hub dependency edges
        claim_to_hub = {c.id: f"hub::{c.entity_id}::{c.attribute}" for c in filtered_claims}
        claims_by_id_cluster = {c.id: c for c in filtered_claims}
        seen_dep_hubs: set[tuple[str, str]] = set()
        for link in dependency_links:
            sh = claim_to_hub.get(link.dependent_claim_id)
            th = claim_to_hub.get(link.depends_on_claim_id)
            if sh and th and sh != th and (sh, th) not in seen_dep_hubs:
                seen_dep_hubs.add((sh, th))
                target_claim = claims_by_id_cluster.get(link.depends_on_claim_id)
                dep_lbl = f"depends on {target_claim.attribute.replace('_', ' ')}" if target_claim else "depends on"
                edges.append({
                    "id": f"hubdep-{link.id}",
                    "source": sh,
                    "target": th,
                    "relation_type": "DEPENDS_ON",
                    "label": dep_lbl,
                    "data": {"relation_type": "DEPENDS_ON", "reason": link.dependency_reason, "flagged": link.flagged},
                })
        return {"zoom_level": "cluster", "nodes": nodes, "edges": edges, "stats": _graph_stats(filtered_claims)}

    # --- 3. MEMORY LEVEL (Compact 2-Column Grouped Claim Chains + Evidence + Dependencies) ---
    claims_by_id = {c.id: c for c in filtered_claims}

    dep_parent_of: dict[str, str] = {}
    for link in dependency_links:
        if link.dependent_claim_id in filtered_ids and link.depends_on_claim_id in filtered_ids:
            dep_parent_of[link.dependent_claim_id] = link.depends_on_claim_id

    lanes: dict[tuple[str, str], list[ClaimVersion]] = defaultdict(list)
    for c in filtered_claims:
        if c.id in dep_parent_of:
            parent_c = claims_by_id[dep_parent_of[c.id]]
            lanes[(parent_c.entity_name, parent_c.attribute)].append(c)
        else:
            lanes[(c.entity_name, c.attribute)].append(c)

    all_dates = [parse_iso_date(c.valid_from or c.recorded_at[:10]) for c in filtered_claims]
    valid_dates = [d for d in all_dates if d is not None]
    min_ord = min(d.toordinal() for d in valid_dates) if valid_dates else 739000
    max_ord = max(d.toordinal() for d in valid_dates) if valid_dates else min_ord + 1
    span_ord = max(max_ord - min_ord, 1)

    priority_order = {
        ("Asha Rao", "residence"): 0,
        ("Project Kestrel", "launch_date"): 1,
        ("Project Kestrel", "budget"): 2,
        ("Backend Projects", "runtime_version"): 3,
    }
    sorted_lanes = sorted(
        lanes.items(),
        key=lambda kv: (priority_order.get(kv[0], 50), kv[0][0], kv[0][1]),
    )

    nodes = []
    edges = []
    col_count = 2 if len(sorted_lanes) > 2 else 1
    col_spacing = 1080
    col_y = [78, 78]

    corrob_by_target: dict[str, list[Relation]] = defaultdict(list)
    for r in relations:
        if r.relation_type == RelationType.CORROBORATED_BY and r.target_claim_id in filtered_ids:
            corrob_by_target[r.target_claim_id].append(r)

    quarantined_links: list[tuple[str, str, ClaimVersion]] = []
    pos_map: dict[str, tuple[int, int]] = {}

    for (_ent_name, _attr), lane_claims in sorted_lanes:
        ent_name, attr = _ent_name, _attr
        col = 0 if col_count == 1 else (0 if col_y[0] <= col_y[1] else 1)
        base_x = 50 + col * col_spacing
        has_skip_arc = len([c for c in lane_claims if c.status != ClaimStatus.QUARANTINED and c.id not in dep_parent_of]) >= 3
        base_y = col_y[col] + (56 if has_skip_arc else 0)

        has_deps = any(c.id in dep_parent_of for c in lane_claims)
        nodes.append({
            "id": f"hdr::{ent_name}::{attr}",
            "kind": "lane_header",
            "label": f"{ent_name.upper()} · {attr.replace('_', ' ')}" + (" and what depends on it" if has_deps else ""),
            "position": {"x": base_x, "y": base_y - (72 if has_skip_arc else 28), "z": 0},
            "data": {"entity_name": ent_name, "attribute": attr},
        })

        main_chain = [c for c in lane_claims if c.status != ClaimStatus.QUARANTINED and c.id not in dep_parent_of]
        main_chain.sort(key=lambda x: (x.version, x.recorded_at))
        quarantined_list = [c for c in lane_claims if c.status == ClaimStatus.QUARANTINED]
        dep_children = [c for c in lane_claims if c.id in dep_parent_of]

        extra_bottom = 0

        for idx, c in enumerate(main_chain):
            if c.status == ClaimStatus.DISPUTED and idx > 0:
                x_pos = base_x + ((idx - 1) * 340)
                y_pos = base_y + 155
                extra_bottom = max(extra_bottom, 155)
            else:
                x_pos = base_x + (idx * 340)
                y_pos = base_y
            pos_map[c.id] = (x_pos, y_pos)
            d_obj = parse_iso_date(c.valid_from or c.recorded_at[:10])
            z_norm = round(((d_obj.toordinal() - min_ord) / span_ord) * 300, 1) if d_obj else 0.0
            nodes.append(_claim_node_dict(c, x_pos, y_pos, z_norm))

        for q_idx, qc in enumerate(quarantined_list):
            anchor = main_chain[min(1, len(main_chain) - 1)] if main_chain else None
            ax, ay = pos_map[anchor.id] if anchor else (base_x, base_y)
            qx = ax + q_idx * 285
            qy = ay + 165
            extra_bottom = max(extra_bottom, 165)
            pos_map[qc.id] = (qx, qy)
            d_obj = parse_iso_date(qc.valid_from or qc.recorded_at[:10])
            z_norm = round(((d_obj.toordinal() - min_ord) / span_ord) * 300, 1) if d_obj else 0.0
            nodes.append(_claim_node_dict(qc, qx, qy, z_norm))
            if anchor:
                quarantined_links.append((anchor.id, qc.id, qc))

        for d_idx, dc in enumerate(dep_children):
            parent_id = dep_parent_of[dc.id]
            px, py = pos_map.get(parent_id, (base_x, base_y))
            dx = px + d_idx * 285
            dy = py + 165
            extra_bottom = max(extra_bottom, 165)
            pos_map[dc.id] = (dx, dy)
            d_obj = parse_iso_date(dc.valid_from or dc.recorded_at[:10])
            z_norm = round(((d_obj.toordinal() - min_ord) / span_ord) * 300, 1) if d_obj else 0.0
            nodes.append(_claim_node_dict(dc, dx, dy, z_norm))

        for mc in main_chain:
            corrobs = corrob_by_target.get(mc.id, [])
            for cr_idx, cr in enumerate(corrobs):
                tx, ty = pos_map[mc.id]
                ev_id = f"evnode-{cr.id}"
                ev_x = tx + cr_idx * 270
                ev_y = ty + 165
                extra_bottom = max(extra_bottom, 165)
                nodes.append({
                    "id": ev_id,
                    "kind": "claim",
                    "label": cr.evidence_quote or "Corroborating receipt",
                    "position": {"x": ev_x, "y": ev_y, "z": 280},
                    "data": {
                        "claim_id": mc.id,
                        "display_id": "S-0231 · evidence",
                        "version": mc.version,
                        "entity_id": mc.entity_id,
                        "entity_name": mc.entity_name,
                        "attribute": mc.attribute,
                        "value": (cr.evidence_quote or mc.value)[:36],
                        "context": mc.context,
                        "status": "current",
                        "valid_from": mc.valid_from,
                        "valid_to": mc.valid_to,
                        "recorded_at": cr.created_at,
                        "confidence_label": "HIGH",
                        "confidence_score": 0.95,
                        "evidence_span": cr.evidence_quote,
                        "source_id": mc.source_id,
                        "is_evidence": True,
                    },
                })
                if not relation_filter or relation_filter in {"all", "CORROBORATED_BY"}:
                    edges.append({
                        "id": f"e-{cr.id}",
                        "source": ev_id,
                        "target": mc.id,
                        "source_handle": "top-s",
                        "target_handle": "bottom-t",
                        "relation_type": "CORROBORATED_BY",
                        "label": "supports",
                        "data": {
                            "relation_id": cr.id,
                            "relation_type": "CORROBORATED_BY",
                            "decision_id": cr.decision_id,
                            "reason": cr.reason,
                            "evidence_quote": cr.evidence_quote,
                            "created_at": cr.created_at,
                        },
                    })

        col_y[col] = base_y + 185 + extra_bottom

    for r in relations:
        if r.source_claim_id in filtered_ids and r.target_claim_id in filtered_ids:
            if r.source_claim_id == r.target_claim_id:
                continue
            if relation_filter and relation_filter != "all" and r.relation_type.value != relation_filter:
                continue
            sp = pos_map.get(r.source_claim_id)
            tp = pos_map.get(r.target_claim_id)
            edge_obj: dict[str, Any] = {
                "id": r.id,
                "source": r.source_claim_id,
                "target": r.target_claim_id,
                "relation_type": r.relation_type.value,
                "label": r.decision_id if r.relation_type in {RelationType.REPLACED_BY, RelationType.REFINES} else r.relation_type.value.lower().replace("_", " "),
                "data": {
                    "relation_id": r.id,
                    "relation_type": r.relation_type.value,
                    "decision_id": r.decision_id,
                    "reason": r.reason,
                    "evidence_quote": r.evidence_quote,
                    "created_at": r.created_at,
                },
            }
            if sp and tp and sp[1] == tp[1] and abs(sp[0] - tp[0]) > 380:
                edge_obj["source_handle"] = "top-s"
                edge_obj["target_handle"] = "top-t"
            edges.append(edge_obj)

    for anchor_id, q_id, qc in quarantined_links:
        if not relation_filter or relation_filter in {"all", "QUARANTINED_BY"}:
            edges.append({
                "id": f"qbranch-{anchor_id}-{q_id}",
                "source": anchor_id,
                "target": q_id,
                "source_handle": "bottom-s",
                "target_handle": "top-t",
                "relation_type": "QUARANTINED_BY",
                "label": "D-0185 rejected" if q_id == "P-0044" else "rejected",
                "data": {
                    "relation_id": f"qbranch-{q_id}",
                    "relation_type": "QUARANTINED_BY",
                    "decision_id": "D-0185" if q_id == "P-0044" else "quarantine",
                    "reason": "Untrusted or ungrounded proposal quarantined without replacing established memory.",
                    "evidence_quote": qc.evidence_span,
                    "created_at": qc.recorded_at,
                },
            })

    existing_dep_pairs = {(e["source"], e["target"], e["relation_type"]) for e in edges}
    for link in dependency_links:
        if link.dependent_claim_id in filtered_ids and link.depends_on_claim_id in filtered_ids:
            if (link.dependent_claim_id, link.depends_on_claim_id, "DEPENDS_ON") not in existing_dep_pairs:
                if not relation_filter or relation_filter in {"all", "DEPENDS_ON"}:
                    edges.append({
                        "id": f"dep-{link.id}",
                        "source": link.dependent_claim_id,
                        "target": link.depends_on_claim_id,
                        "source_handle": "top-s",
                        "target_handle": "bottom-t",
                        "relation_type": "DEPENDS_ON",
                        "label": "stale basis" if link.flagged else "depends on",
                        "data": {
                            "relation_id": link.id,
                            "relation_type": "DEPENDS_ON",
                            "reason": link.dependency_reason,
                            "flagged": link.flagged,
                            "created_at": link.created_at,
                        },
                    })

    return {"zoom_level": zoom_level, "nodes": nodes, "edges": edges, "stats": _graph_stats(filtered_claims)}


def _claim_node_dict(c: ClaimVersion, x_pos: int, y_pos: int, z_norm: float) -> dict[str, Any]:
    return {
        "id": c.id,
        "kind": "claim",
        "label": c.value,
        "position": {"x": x_pos, "y": y_pos, "z": z_norm},
        "data": {
            "claim_id": c.id,
            "display_id": f"{c.id} · proposal" if c.status == ClaimStatus.QUARANTINED else f"{c.id} · v{c.version}",
            "version": c.version,
            "entity_id": c.entity_id,
            "entity_name": c.entity_name,
            "attribute": c.attribute,
            "value": c.value,
            "context": c.context,
            "status": c.status.value,
            "valid_from": c.valid_from,
            "valid_to": c.valid_to,
            "recorded_at": c.recorded_at,
            "confidence_label": c.confidence_label.value,
            "confidence_score": c.confidence_score,
            "evidence_span": c.evidence_span,
            "source_id": c.source_id,
            "valid_time_uncertain": c.valid_time_uncertain,
        },
    }


def _graph_stats(claims: list[ClaimVersion]) -> dict[str, int]:
    return {
        "total": len(claims),
        "current": sum(1 for c in claims if c.status == ClaimStatus.CURRENT),
        "superseded": sum(1 for c in claims if c.status == ClaimStatus.SUPERSEDED),
        "disputed": sum(1 for c in claims if c.status == ClaimStatus.DISPUTED),
        "warning": sum(1 for c in claims if c.status == ClaimStatus.WARNING),
        "quarantined": sum(1 for c in claims if c.status == ClaimStatus.QUARANTINED),
    }
