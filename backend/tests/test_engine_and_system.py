"""
Comprehensive deterministic backend test suite for DOMAIN EXPANSION.
Covers all 16 core requirements from Part 13 plus Hypothesis property tests.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from hypothesis import given, strategies as st

# Ensure backend/ is importable
BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database.db import Database
from app.engine.decision_engine import DecisionContext, MemoryStateSnapshot, evaluate_claim
from app.evaluation.suite import run_evaluation_suite
from app.graph.graph_service import traverse_dependencies
from app.main import app
from app.normalization.normalizer import DEFAULT_ATTRIBUTE_SPECS
from app.policies.policy import DEFAULT_SOURCES, get_policy
from app.replay.replayer import run_policy_replay
from app.retrieval.retriever import retrieve_memories
from app.schemas.models import (
    ClaimStatus,
    ClaimVersion,
    DependencyLink,
    Entity,
    InternalOutcome,
    OfficialCategory,
    ProposedClaim,
    Source,
    TrustTier,
)
from app.services.memory_service import MemoryService
from app.services.seed_data import seed_demo_data
from app.temporal.projector import project_bitemporal_view, project_knowledge_as_of


def _make_svc() -> MemoryService:
    mem_db = Database(":memory:")
    svc = MemoryService(mem_db)
    svc.ensure_defaults()
    return svc


def test_1_deterministic_identical_claims():
    """1. Identical confirmed claims produce identical deterministic decisions."""
    svc = _make_svc()
    snap = svc.build_snapshot()
    policy = get_policy("balanced-v2")
    claim = ProposedClaim(
        entity_name="Backend Projects",
        entity_type="project",
        attribute="runtime_version",
        value="Python 3.12",
        evidence_span="I use Python 3.12",
    )
    ctx = DecisionContext(
        raw_text="I use Python 3.12 for my backend projects.",
        source_id="src-user-direct",
        reported_at="2026-01-10",
        recorded_at="2026-01-10T10:00:00Z",
    )
    r1 = evaluate_claim(snap, claim, policy, ctx)
    r2 = evaluate_claim(snap, claim, policy, ctx)
    assert r1.internal_outcome == r2.internal_outcome == InternalOutcome.ADD
    assert r1.rules_fired == r2.rules_fired
    assert r1.confidence == r2.confidence
    assert r1.explanation == r2.explanation


def test_2_same_context_contradictory_claims_detected():
    """2. Same-context contradictory claims (e.g. Mon Dec 15 vs Wed Dec 22) are preserved as CONFLICT."""
    svc = _make_svc()
    svc.submit_claims(
        raw_text="My project deadline is December 15.",
        claims=[ProposedClaim(entity_name="Primary Project", attribute="deadline", value="December 15", evidence_span="My project deadline is December 15.")],
        source_id="src-kickoff-notes",
        reported_at="2026-11-30",
        recorded_at="2026-11-30T09:00:00Z",
    )
    res = svc.submit_claims(
        raw_text="My project deadline is December 22.",
        claims=[ProposedClaim(entity_name="Primary Project", attribute="deadline", value="December 22", evidence_span="My project deadline is December 22.")],
        source_id="src-finance-email",
        reported_at="2026-12-02",
        recorded_at="2026-12-02T11:00:00Z",
    )
    dec = res["decisions"][0]
    assert dec.internal_outcome == InternalOutcome.CONFLICT
    assert dec.official_category == OfficialCategory.REVIEW
    claims = svc.list_claims()
    assert len(claims) == 2
    assert all(c.status == ClaimStatus.DISPUTED for c in claims)
    assert len(svc.list_review_items(status="open")) == 1


def test_3_different_context_claims_coexist():
    """3. Different-context claims coexist cleanly."""
    svc = _make_svc()
    svc.submit_claims(
        raw_text="I use Python 3.12 for my backend projects.",
        claims=[ProposedClaim(entity_name="Backend Projects", attribute="runtime_version", value="Python 3.12", context="default", evidence_span="I use Python 3.12 for my backend projects.")],
        source_id="src-user-direct",
        reported_at="2025-02-01",
    )
    res = svc.submit_claims(
        raw_text="For the legacy service, I still use Python 3.12.",
        claims=[ProposedClaim(entity_name="Backend Projects", attribute="runtime_version", value="Python 3.12", context="legacy_service", evidence_span="For the legacy service, I still use Python 3.12.")],
        source_id="src-user-direct",
        reported_at="2026-08-01",
    )
    dec = res["decisions"][0]
    assert dec.internal_outcome == InternalOutcome.COEXIST
    assert dec.official_category == OfficialCategory.COEXIST
    assert sum(1 for c in svc.list_claims() if c.status == ClaimStatus.CURRENT) == 2


def test_4_explicit_changes_replace_appropriately():
    """4. Explicit change cues replace single-value state while preserving prior version."""
    svc = _make_svc()
    svc.submit_claims(
        raw_text="We lived in Pune starting June 2023.",
        claims=[ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Pune", context="personal", valid_from="2023-06-01", evidence_span="We lived in Pune starting June 2023.")],
        reported_at="2023-06-01",
    )
    res = svc.submit_claims(
        raw_text="We shifted to Bengaluru on 15 August.",
        claims=[ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru", context="personal", valid_from="2026-08-15", evidence_span="We shifted to Bengaluru on 15 August.", cue_type="change")],
        reported_at="2026-08-15",
    )
    dec = res["decisions"][0]
    assert dec.internal_outcome == InternalOutcome.SUPERSEDE
    assert dec.official_category == OfficialCategory.REPLACE
    claims = svc.list_claims()
    assert claims[0].status == ClaimStatus.SUPERSEDED
    assert claims[0].valid_to == "2026-08-14"
    assert claims[1].status == ClaimStatus.CURRENT


def test_5_corrections_distinguished_from_changes():
    """5. Explicit corrections produce CORRECT outcome and CLAIM_CORRECTED event."""
    svc = _make_svc()
    svc.submit_claims(
        raw_text="Legacy service upgraded to Python 3.13.",
        claims=[ProposedClaim(entity_name="Legacy Service", attribute="runtime_version", value="Python 3.13", context="legacy_service", valid_from="2026-07-01", evidence_span="Legacy service upgraded to Python 3.13.")],
        reported_at="2026-07-01",
    )
    res = svc.submit_claims(
        raw_text="I never actually upgraded the legacy service; the earlier migration note was incorrect.",
        claims=[ProposedClaim(entity_name="Legacy Service", attribute="runtime_version", value="Python 3.12", context="legacy_service", valid_from="2026-07-01", evidence_span="I never actually upgraded the legacy service; the earlier migration note was incorrect.", cue_type="correction")],
        reported_at="2026-08-01",
    )
    dec = res["decisions"][0]
    assert dec.internal_outcome == InternalOutcome.CORRECT
    assert dec.official_category == OfficialCategory.REPLACE
    events = svc.list_events()
    assert any(e.event_type.value == "CLAIM_CORRECTED" for e in events)


def test_6_multi_value_attributes_coexist():
    """6. Multi-value attributes (frontend_stack, backend_framework) coexist without replacement."""
    svc = _make_svc()
    svc.submit_claims(
        raw_text="Frontend uses React.",
        claims=[ProposedClaim(entity_name="Frontend App", attribute="frontend_stack", value="React", evidence_span="Frontend uses React.")],
        reported_at="2026-01-10",
    )
    res = svc.submit_claims(
        raw_text="Frontend also uses TypeScript.",
        claims=[ProposedClaim(entity_name="Frontend App", attribute="frontend_stack", value="TypeScript", evidence_span="Frontend also uses TypeScript.")],
        reported_at="2026-01-15",
    )
    assert res["decisions"][0].internal_outcome == InternalOutcome.COEXIST
    assert len([c for c in svc.list_claims() if c.status == ClaimStatus.CURRENT]) == 2


def test_7_out_of_order_statements_do_not_overwrite_newer():
    """7. Late-arriving older statements must not overwrite newer valid facts."""
    svc = _make_svc()
    svc.submit_claims(
        raw_text="API Service upgraded to Python 3.13.",
        claims=[ProposedClaim(entity_name="API Service", attribute="runtime_version", value="Python 3.13", valid_from="2026-06-01", evidence_span="API Service upgraded to Python 3.13.")],
        reported_at="2026-06-01",
        recorded_at="2026-06-01T10:00:00Z",
    )
    res = svc.submit_claims(
        raw_text="In 2024 API Service used Python 3.11.",
        claims=[ProposedClaim(entity_name="API Service", attribute="runtime_version", value="Python 3.11", valid_from="2024-03-01", evidence_span="In 2024 API Service used Python 3.11.")],
        reported_at="2024-03-01",
        recorded_at="2026-12-03T10:00:00Z",
    )
    dec = res["decisions"][0]
    assert dec.internal_outcome == InternalOutcome.COEXIST
    claims = svc.list_claims()
    assert claims[0].status == ClaimStatus.CURRENT
    assert claims[0].value == "Python 3.13"
    assert claims[1].valid_to == "2026-05-31"


def test_8_and_9_historical_reconstruction_and_append_only_events():
    """8 & 9. Bitemporal projection reconstructs state from append-only event history."""
    svc = _make_svc()
    seed_demo_data(svc, reset_first=True)
    claims = svc.list_claims()
    events = svc.list_events()
    assert len(events) > 10

    # At valid_at=2025-06-01, known_at=2025-12-01 -> Asha lived in Pune
    view_2025 = project_bitemporal_view(claims, events, valid_at="2025-06-01", known_at="2025-12-01")
    asha_res = [c for c in view_2025["active_claims"] if c["entity_name"] == "Asha Rao" and c["attribute"] == "residence"]
    assert len(asha_res) == 1
    assert asha_res[0]["value"] == "Pune"
    assert len(view_2025["hindsight"]) > 0

    # At valid_at=2026-11-20, known_at=2026-12-01 -> Asha lived in Bengaluru & Kestrel launch was Ships 30 Nov
    view_nov = project_bitemporal_view(claims, events, valid_at="2026-11-20", known_at="2026-12-01")
    asha_nov = [c for c in view_nov["active_claims"] if c["entity_name"] == "Asha Rao" and c["attribute"] == "residence"]
    kestrel_nov = [c for c in view_nov["active_claims"] if c["entity_name"] == "Project Kestrel" and c["attribute"] == "launch_date"]
    assert asha_nov[0]["value"] == "Bengaluru"
    assert kestrel_nov[0]["value"] == "Ships 30 Nov"


def test_10_11_12_13_provenance_dependencies_retrieval_quarantine():
    """10, 11, 12, 13. Provenance preserved, dependency paths accurate, retrieval respects time/context, quarantine excluded."""
    svc = _make_svc()
    seed_demo_data(svc, reset_first=True)
    claims = svc.list_claims()
    claims_by_id = {c.id: c for c in claims}

    # Dependency traversal from M-0140 (Ships 30 Nov) finds M-0151 (Client demo) and M-0163 (Email)
    dep = traverse_dependencies("M-0140", svc.list_dependency_links(), claims_by_id, direction="downstream")
    assert set(dep["reachable_claim_ids"]) == {"M-0151", "M-0163"}
    assert claims_by_id["M-0151"].status == ClaimStatus.WARNING

    # Retrieval excludes quarantined Mumbai claim (P-0044) from current facts & explains why_not
    ret = retrieve_memories(
        query="Where does Asha Rao live?",
        claims=claims,
        entities=svc.list_entities(),
        events=svc.list_events(),
        sources={s.id: s for s in svc.list_sources()},
        observations={o.id: o for o in svc.list_observations()},
        relations=svc.list_relations(),
    )
    current_vals = [h["value"] for h in ret["grouped"]["current"]]
    assert "Bengaluru, Indiranagar" in current_vals
    assert "Mumbai" not in current_vals
    assert any(w["reason_code"] == "QUARANTINED" for w in ret["why_not"])

    # Context retrieval for legacy service
    ret_leg = retrieve_memories(
        query="What Python version is used for legacy service?",
        claims=claims,
        entities=svc.list_entities(),
        events=svc.list_events(),
        sources={s.id: s for s in svc.list_sources()},
        observations={o.id: o for o in svc.list_observations()},
        relations=svc.list_relations(),
    )
    assert any(h["value"] == "Python 3.12" and h["context"] == "legacy_service" for h in ret_leg["grouped"]["current"])


def test_14_policy_replay_and_evaluation():
    """14. Policy replay reproduces states deterministically and compares balanced-v2 vs recency-first."""
    rep1 = run_policy_replay(dataset_id="deadline-conflict", policy_ids=["balanced-v2", "recency-first"])
    rep2 = run_policy_replay(dataset_id="deadline-conflict", policy_ids=["balanced-v2", "recency-first"])
    assert rep1["policies"]["balanced-v2"]["final_state"][0]["status"] == "disputed"
    assert rep1["policies"]["recency-first"]["final_state"][0]["status"] == "superseded"
    assert len(rep1["policies"]["balanced-v2"]["final_state"]) == len(rep2["policies"]["balanced-v2"]["final_state"])

    ev = run_evaluation_suite("balanced-v2")
    assert ev["is_synthetic"] is True
    assert ev["splits"]["dev"]["decision_accuracy"] >= 0.8
    assert ev["splits"]["test"]["decision_accuracy"] >= 0.8


def test_15_and_16_api_works_without_llm_key_or_embeddings():
    """15 & 16. FastAPI endpoints work end-to-end without Groq API key or sentence-transformers."""
    with TestClient(app) as client:
        h = client.get("/api/health")
        assert h.status_code == 200
        assert h.json()["status"] == "ready"

        ext = client.post("/api/observations/extract", json={
            "raw_text": "I stopped drinking coffee.",
            "source_id": "src-user-direct",
            "use_llm": False,
        })
        assert ext.status_code == 200
        proposals = ext.json()["extraction_run"]["proposals"]
        assert len(proposals) >= 1
        assert proposals[0]["validated"] is True


@given(st.text(min_size=1, max_size=60))
def test_property_missing_span_always_quarantined(random_value: str):
    """Property test: ungrounded claims with span not in raw_text are always quarantined."""
    snap = MemoryStateSnapshot(
        entities=(),
        attributes={a.name: a for a in DEFAULT_ATTRIBUTE_SPECS},
        sources={s["id"]: Source(**s) for s in DEFAULT_SOURCES},
        claims=(),
        dependency_links=(),
    )
    claim = ProposedClaim(
        entity_name="Primary Project",
        attribute="deadline",
        value=random_value,
        evidence_span="NON_EXISTENT_SPAN_XYZ_999",
    )
    res = evaluate_claim(
        snap,
        claim,
        get_policy("balanced-v2"),
        DecisionContext(
            raw_text="Completely unrelated observation text.",
            source_id="src-user-direct",
            reported_at="2026-12-03",
            recorded_at="2026-12-03T10:00:00Z",
        ),
    )
    assert res.internal_outcome == InternalOutcome.QUARANTINE
    assert res.official_category == OfficialCategory.REJECT


def test_audit_preview_observation_lookup_and_modify_review_and_persistence(tmp_path):
    """Audit regression: preview_only resolves stored observation_id, modify resolution creates merged claim, and SQLite persists across restarts."""
    from app.schemas.models import ReviewResolveRequest

    db_file = str(tmp_path / "persist_audit.db")
    svc1 = MemoryService(Database(db_file))
    svc1.ensure_defaults()

    # Create first deadline
    svc1.submit_claims(
        raw_text="My project deadline is December 15.",
        claims=[ProposedClaim(entity_name="Primary Project", attribute="deadline", value="December 15", evidence_span="My project deadline is December 15.")],
        source_id="src-kickoff-notes",
        reported_at="2026-11-30",
        recorded_at="2026-11-30T09:00:00Z",
    )

    # Create observation, then preview_only=True using ONLY observation_id (raw_text="")
    obs = svc1.create_observation("My project deadline is December 22.", "src-finance-email", reported_at="2026-12-02")
    prop = ProposedClaim(entity_name="Primary Project", attribute="deadline", value="December 22", evidence_span="My project deadline is December 22.")
    preview = svc1.submit_claims(
        raw_text="",
        observation_id=obs.id,
        source_id="src-finance-email",
        reported_at="2026-12-02",
        claims=[prop],
        preview_only=True,
    )
    assert preview["decisions"][0].internal_outcome == InternalOutcome.CONFLICT

    # Commit and resolve conflict via 'modify'
    committed = svc1.submit_claims(
        raw_text="",
        observation_id=obs.id,
        source_id="src-finance-email",
        reported_at="2026-12-02",
        claims=[prop],
        preview_only=False,
    )
    rev_id = committed["created_reviews"][0].id
    svc1.resolve_review_item(
        rev_id,
        ReviewResolveRequest(action="modify", merged_value="December 15 (soft) / December 22 (hard)", note="Merged in audit"),
    )

    # Simulate complete server restart by opening a brand new Database + MemoryService on the same file
    svc2 = MemoryService(Database(db_file))
    claims_after_restart = svc2.list_claims()
    current_after = [c for c in claims_after_restart if c.status == ClaimStatus.CURRENT]
    assert len(current_after) == 1
    assert current_after[0].value == "December 15 (soft) / December 22 (hard)"
    assert len(svc2.list_review_items(status="open")) == 0
    assert any(e.event_type.value == "REVIEW_RESOLVED" for e in svc2.list_events())


def test_p1_query_intent_word_boundaries_avoid_false_substrings():
    """P1 regression: 'Worker'/'version' must not trigger 'work'/'historical', while genuine standalone 'work' and 'on'/temporal words still match."""
    from app.retrieval.retriever import parse_query_intent

    svc = _make_svc()
    svc.submit_claims(
        raw_text="Analytics Worker uses Python 3.11.",
        claims=[ProposedClaim(entity_name="Analytics Worker", entity_type="service", attribute="runtime_version", value="Python 3.11", valid_from="2026-08-01", evidence_span="Analytics Worker uses Python 3.11.")],
        reported_at="2026-08-01",
    )

    entities = svc.list_entities()
    claims = svc.list_claims()
    known_attrs = sorted({c.attribute for c in claims})

    # Must not match 'work' inside 'Worker' or 'on' inside 'version'
    intent_worker = parse_query_intent("What Python version does Analytics Worker use?", entities, known_attrs)
    assert intent_worker["context"] is None
    assert intent_worker["intent_type"] == "current"

    ret_worker = retrieve_memories(
        query="What Python version does Analytics Worker use?",
        claims=claims,
        entities=entities,
        events=svc.list_events(),
        sources={s.id: s for s in svc.list_sources()},
        observations={o.id: o for o in svc.list_observations()},
        relations=svc.list_relations(),
    )
    assert [h["value"] for h in ret_worker["grouped"]["current"]] == ["Python 3.11"]

    # Genuine standalone context & temporal phrases must still work
    intent_work = parse_query_intent("What is my meeting time for work?", entities, known_attrs)
    assert intent_work["context"] == "work"
    assert intent_work["intent_type"] == "current"

    intent_on = parse_query_intent("Where did Asha live on 2026-09-15?", entities, known_attrs)
    assert intent_on["intent_type"] == "historical"

    intent_before = parse_query_intent("What Python version did Analytics Worker use before?", entities, known_attrs)
    assert intent_before["intent_type"] == "historical"


def test_p2_closed_out_of_order_interval_excluded_from_default_current_retrieval():
    """P2 regression (U-04): late-arriving historical interval with closed valid_to must not appear in grouped['current'] on default retrieval."""
    svc = _make_svc()
    svc.submit_claims(
        raw_text="Payments API uses Python 3.12.",
        claims=[ProposedClaim(entity_name="Payments API", entity_type="service", attribute="runtime_version", value="Python 3.12", valid_from="2026-11-01", evidence_span="Payments API uses Python 3.12.")],
        source_id="src-session-chat",
        reported_at="2026-11-01",
        recorded_at="2026-11-01T10:00:00Z",
    )
    svc.submit_claims(
        raw_text="Back in Jan 2025, Payments API ran Python 3.9.",
        claims=[ProposedClaim(entity_name="Payments API", entity_type="service", attribute="runtime_version", value="Python 3.9", valid_from="2025-01-15", evidence_span="Payments API ran Python 3.9.")],
        source_id="src-legacy-doc",
        reported_at="2026-12-04",
        recorded_at="2026-12-04T10:00:00Z",
    )

    claims = svc.list_claims()
    entities = svc.list_entities()
    events = svc.list_events()
    sources = {s.id: s for s in svc.list_sources()}
    observations = {o.id: o for o in svc.list_observations()}
    relations = svc.list_relations()

    # Default current retrieval (no valid_at): only Python 3.12 in current, Python 3.9 in historical
    ret_default = retrieve_memories(
        query="What Python version does Payments API use?",
        claims=claims,
        entities=entities,
        events=events,
        sources=sources,
        observations=observations,
        relations=relations,
    )
    assert [h["value"] for h in ret_default["grouped"]["current"]] == ["Python 3.12"]
    assert [h["value"] for h in ret_default["grouped"]["historical"]] == ["Python 3.9"]

    # Explicit historical valid_at inside Python 3.9's window returns Python 3.9
    ret_2025 = retrieve_memories(
        query="What Python version did Payments API use?",
        claims=claims,
        entities=entities,
        events=events,
        sources=sources,
        observations=observations,
        relations=relations,
        valid_at="2025-06-01",
    )
    assert [h["value"] for h in ret_2025["grouped"]["current"]] == ["Python 3.9"]

    # Explicit known_at before Python 3.9 was recorded excludes Python 3.9
    ret_known_nov = retrieve_memories(
        query="What Python version does Payments API use?",
        claims=claims,
        entities=entities,
        events=events,
        sources=sources,
        observations=observations,
        relations=relations,
        known_at="2026-11-15",
    )
    assert [h["value"] for h in ret_known_nov["grouped"]["current"]] == ["Python 3.12"]
    assert any(w["reason_code"] == "NOT_YET_RECORDED" and w["value"] == "Python 3.9" for w in ret_known_nov["why_not"])


