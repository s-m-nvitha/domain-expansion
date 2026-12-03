"""FastAPI REST endpoints for DOMAIN EXPANSION."""

from __future__ import annotations

from typing import Any, Optional
from fastapi import APIRouter, HTTPException, Query

from app.config import settings
from app.database.db import db
from app.evaluation.suite import run_evaluation_suite
from app.extraction.llm_adapter import extract_claims_from_text
from app.graph.graph_service import build_graph_view, trace_revision_chain, traverse_dependencies
from app.policies.policy import BUILTIN_POLICIES
from app.replay.replayer import REPLAY_DATASETS, run_policy_replay
from app.retrieval.retriever import retrieve_memories
from app.schemas.models import (
    ClaimSubmitRequest,
    ObservationCreateRequest,
    ReplayRequest,
    RetrievalQueryRequest,
    ReviewResolveRequest,
)
from app.services.memory_service import MemoryService
from app.services.seed_data import SCENARIO_SHELF, seed_demo_data
from app.temporal.projector import diff_between_times, project_bitemporal_view


router = APIRouter(prefix="/api")
service = MemoryService(db)


@router.get("/health")
def health_check() -> dict[str, Any]:
    claims = service.list_claims()
    reviews = service.list_review_items(status="open")
    return {
        "status": "ready",
        "project": "DOMAIN EXPANSION",
        "tagline": "A memory system that evolves without losing its history.",
        "sqlite_wal": db.wal_mode_enabled(),
        "llm_configured": bool(settings.groq_api_key.strip()),
        "llm_model": settings.groq_model if settings.groq_api_key.strip() else "deterministic-fallback",
        "embeddings_enabled": settings.enable_embeddings,
        "stats": {
            "claims_total": len(claims),
            "current": sum(1 for c in claims if c.status.value == "current"),
            "disputed": sum(1 for c in claims if c.status.value == "disputed"),
            "superseded": sum(1 for c in claims if c.status.value == "superseded"),
            "warning": sum(1 for c in claims if c.status.value == "warning"),
            "quarantined": sum(1 for c in claims if c.status.value == "quarantined"),
            "open_reviews": len(reviews),
        },
    }


@router.get("/metadata")
def get_metadata() -> dict[str, Any]:
    return {
        "sources": [s.model_dump() for s in service.list_sources()],
        "entities": [e.model_dump() for e in service.list_entities()],
        "attributes": [a.model_dump() for a in service.list_attributes()],
        "policies": [p.model_dump() for p in BUILTIN_POLICIES.values()],
    }


@router.post("/observations/extract")
async def create_and_extract_observation(req: ObservationCreateRequest) -> dict[str, Any]:
    obs = service.create_observation(
        raw_text=req.raw_text,
        source_id=req.source_id,
        reported_at=req.reported_at,
        entered_by=req.entered_by,
        context_hint=req.context_hint,
        is_demo=False,
    )
    extraction = await extract_claims_from_text(
        raw_text=obs.raw_text,
        reported_at=obs.reported_at,
        context_hint=obs.context_hint,
        use_llm=req.use_llm,
    )
    run = service.record_extraction_run(
        observation_id=obs.id,
        provider=extraction["provider"],
        model=extraction["model"],
        proposals=extraction["proposals"],
        validation=extraction["validation"],
    )
    return {
        "observation": obs.model_dump(),
        "extraction_run": run.model_dump(),
        "fallback_used": extraction.get("fallback_used", False),
    }


@router.post("/claims/submit")
def submit_confirmed_claims(req: ClaimSubmitRequest) -> dict[str, Any]:
    if not req.claims:
        raise HTTPException(status_code=400, detail="At least one claim must be provided.")
    if not req.observation_id and not req.raw_text:
        raise HTTPException(status_code=400, detail="Either observation_id or raw_text is required.")
    res = service.submit_claims(
        raw_text=req.raw_text or "",
        claims=req.claims,
        source_id=req.source_id,
        reported_at=req.reported_at,
        context_hint=req.context_hint,
        policy_id=req.policy_id,
        observation_id=req.observation_id,
        preview_only=req.preview_only,
        send_to_review=req.send_to_review,
    )
    return {
        "observation": res["observation"].model_dump(),
        "preview_only": res["preview_only"],
        "decisions": [d.model_dump() for d in res["decisions"]],
        "created_claims": [c.model_dump() for c in res["created_claims"]],
        "created_reviews": [r.model_dump() for r in res["created_reviews"]],
    }


@router.get("/claims")
def list_claims() -> dict[str, Any]:
    claims = service.list_claims()
    return {"claims": [c.model_dump() for c in claims]}


@router.get("/claims/{claim_id}")
def get_claim_details(claim_id: str) -> dict[str, Any]:
    claim = service.get_claim(claim_id)
    if not claim:
        raise HTTPException(status_code=404, detail=f"Claim '{claim_id}' not found.")
    claims = service.list_claims()
    claims_by_id = {c.id: c for c in claims}
    relations = service.list_relations()
    dep_links = service.list_dependency_links()
    decisions = service.list_decisions(limit=200)
    sources = {s.id: s for s in service.list_sources()}
    observations = {o.id: o for o in service.list_observations()}

    related = [
        r.model_dump()
        for r in relations
        if r.source_claim_id == claim_id or r.target_claim_id == claim_id
    ]
    downstream = traverse_dependencies(claim_id, dep_links, claims_by_id, direction="downstream")
    upstream = traverse_dependencies(claim_id, dep_links, claims_by_id, direction="upstream")
    rev_chain_ids = trace_revision_chain(claim_id, relations, claims_by_id)
    matching_decisions = [
        d.model_dump()
        for d in decisions
        if any(sd.claim_id == claim_id for sd in d.state_diff)
        or d.observation_id == claim.observation_id
    ]

    return {
        "claim": claim.model_dump(),
        "source": sources.get(claim.source_id).model_dump() if claim.source_id in sources else None,
        "observation": observations.get(claim.observation_id).model_dump() if claim.observation_id in observations else None,
        "relations": related,
        "revision_chain": [claims_by_id[cid].model_dump() for cid in rev_chain_ids if cid in claims_by_id],
        "downstream_dependencies": downstream,
        "upstream_dependencies": upstream,
        "decisions": matching_decisions,
    }


@router.get("/claims/{claim_id}/dependencies")
def get_claim_dependencies(claim_id: str) -> dict[str, Any]:
    claims = service.list_claims()
    claims_by_id = {c.id: c for c in claims}
    if claim_id not in claims_by_id:
        raise HTTPException(status_code=404, detail=f"Claim '{claim_id}' not found.")
    links = service.list_dependency_links()
    return {
        "downstream": traverse_dependencies(claim_id, links, claims_by_id, direction="downstream"),
        "upstream": traverse_dependencies(claim_id, links, claims_by_id, direction="upstream"),
    }


@router.get("/decisions")
def list_decisions(limit: int = Query(default=40, le=200)) -> dict[str, Any]:
    return {"decisions": [d.model_dump() for d in service.list_decisions(limit=limit)]}


@router.get("/decisions/{decision_id}")
def get_decision(decision_id: str) -> dict[str, Any]:
    dec = service.get_decision(decision_id)
    if not dec:
        raise HTTPException(status_code=404, detail=f"Decision '{decision_id}' not found.")
    return {"decision": dec.model_dump()}


@router.post("/retrieval/query")
def query_memories(req: RetrievalQueryRequest) -> dict[str, Any]:
    return retrieve_memories(
        query=req.query,
        claims=service.list_claims(),
        entities=service.list_entities(),
        events=service.list_events(),
        sources={s.id: s for s in service.list_sources()},
        observations={o.id: o for o in service.list_observations()},
        relations=service.list_relations(),
        valid_at=req.valid_at,
        known_at=req.known_at,
        context=req.context,
        include_quarantined=req.include_quarantined,
    )


@router.get("/graph")
def get_graph(
    zoom_level: str = Query(default="memory", pattern="^(mesh|cluster|memory)$"),
    entity: Optional[str] = None,
    cluster: Optional[str] = None,
    context: Optional[str] = None,
    status: Optional[str] = None,
    relation: Optional[str] = None,
) -> dict[str, Any]:
    return build_graph_view(
        entities=service.list_entities(),
        claims=service.list_claims(),
        relations=service.list_relations(),
        dependency_links=service.list_dependency_links(),
        observations={o.id: o for o in service.list_observations()},
        zoom_level=zoom_level,
        entity_filter=entity,
        cluster_filter=cluster,
        context_filter=context,
        status_filter=status,
        relation_filter=relation,
    )


@router.get("/timeline")
def get_timeline(
    valid_at: Optional[str] = None,
    known_at: Optional[str] = None,
    diff_from: Optional[str] = None,
    diff_to: Optional[str] = None,
) -> dict[str, Any]:
    claims = service.list_claims()
    events = service.list_events()
    view = project_bitemporal_view(claims, events, valid_at=valid_at, known_at=known_at)
    if diff_from and diff_to:
        view["diff"] = diff_between_times(claims, events, diff_from, diff_to)
    return view


@router.get("/reviews")
def list_reviews(status: Optional[str] = None) -> dict[str, Any]:
    items = service.list_review_items(status=status)
    claims_by_id = {c.id: c.model_dump() for c in service.list_claims()}
    sources = {s.id: s.model_dump() for s in service.list_sources()}
    return {
        "reviews": [r.model_dump() for r in items],
        "claims_by_id": claims_by_id,
        "sources": sources,
    }


@router.post("/reviews/{review_id}/resolve")
def resolve_review(review_id: str, req: ReviewResolveRequest) -> dict[str, Any]:
    try:
        updated = service.resolve_review_item(review_id, req)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"review": updated.model_dump()}


@router.get("/events")
def list_events() -> dict[str, Any]:
    return {"events": [e.model_dump() for e in service.list_events()]}


@router.get("/replay/datasets")
def list_replay_datasets() -> dict[str, Any]:
    return {
        "datasets": [
            {
                "id": ds["id"],
                "name": ds["name"],
                "description": ds["description"],
                "is_synthetic": ds["is_synthetic"],
                "step_count": len(ds["steps"]),
            }
            for ds in REPLAY_DATASETS.values()
        ]
    }


@router.post("/replay/run")
def execute_replay(req: ReplayRequest) -> dict[str, Any]:
    return run_policy_replay(dataset_id=req.dataset_id, policy_ids=req.policy_ids)


@router.get("/evaluation/run")
def execute_evaluation(policy_id: str = "balanced-v2") -> dict[str, Any]:
    return run_evaluation_suite(policy_id=policy_id)


@router.get("/demo/scenarios")
def get_demo_scenarios() -> dict[str, Any]:
    return {
        "scenarios": [
            {
                **sc,
                "claims": [c.model_dump() for c in sc["claims"]],
            }
            for sc in SCENARIO_SHELF
        ]
    }


@router.post("/demo/reset")
def reset_demo_state() -> dict[str, Any]:
    return seed_demo_data(service, reset_first=True)
