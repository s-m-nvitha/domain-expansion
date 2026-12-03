"""
Synthetic Evaluation Suite for DOMAIN EXPANSION.
Measures real execution of the decision engine & bitemporal retrieval on separated
development and test scenario sets. Explicitly labeled synthetic.
"""

from __future__ import annotations

import time
from typing import Any

from app.database.db import Database
from app.retrieval.retriever import retrieve_memories
from app.schemas.models import ProposedClaim
from app.services.memory_service import MemoryService


def _build_eval_scenarios() -> dict[str, list[dict[str, Any]]]:
    """
    Separated dev and test scenarios covering all 12 required behaviors:
    duplicate, refinement, replacement, correction, conflict, different contexts,
    multi-valued, out-of-order, ambiguous dates, unsupported, dependency impact, historical retrieval.
    """
    dev_cases = [
        {
            "id": "DEV-01",
            "category": "exact_duplicate",
            "setup": [
                ("I use React and TypeScript.", "src-user-direct", "2026-01-10", ProposedClaim(entity_name="Web App", entity_type="project", attribute="frontend_stack", value="React and TypeScript", evidence_span="I use React and TypeScript.")),
            ],
            "probe": ("Web App uses React and TypeScript.", "src-order-receipt", "2026-02-01", ProposedClaim(entity_name="Web App", entity_type="project", attribute="frontend_stack", value="React and TypeScript", evidence_span="Web App uses React and TypeScript.")),
            "expected_outcome": "CORROBORATE",
            "expected_category": "Coexist",
        },
        {
            "id": "DEV-02",
            "category": "refinement",
            "setup": [
                ("Asha lives in Bengaluru.", "src-user-direct", "2026-08-15", ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru", context="personal", evidence_span="Asha lives in Bengaluru.")),
            ],
            "probe": ("Asha moved to Indiranagar.", "src-user-direct", "2026-11-26", ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru, Indiranagar", context="personal", evidence_span="Asha moved to Indiranagar.", cue_type="refinement")),
            "expected_outcome": "REFINE",
            "expected_category": "Modify",
        },
        {
            "id": "DEV-03",
            "category": "explicit_replacement",
            "setup": [
                ("Backend uses Python 3.12.", "src-user-direct", "2025-01-01", ProposedClaim(entity_name="API Service", entity_type="service", attribute="runtime_version", value="Python 3.12", evidence_span="Backend uses Python 3.12.")),
            ],
            "probe": ("API Service upgraded to Python 3.13.", "src-user-direct", "2026-06-01", ProposedClaim(entity_name="API Service", entity_type="service", attribute="runtime_version", value="Python 3.13", evidence_span="API Service upgraded to Python 3.13.", cue_type="change")),
            "expected_outcome": "SUPERSEDE",
            "expected_category": "Replace",
        },
        {
            "id": "DEV-04",
            "category": "explicit_correction",
            "setup": [
                ("Legacy service uses Python 3.13.", "src-kickoff-notes", "2026-07-01", ProposedClaim(entity_name="Legacy Service", entity_type="service", attribute="runtime_version", value="Python 3.13", evidence_span="Legacy service uses Python 3.13.")),
            ],
            "probe": ("The earlier note was incorrect; Legacy Service uses Python 3.12.", "src-user-direct", "2026-07-10", ProposedClaim(entity_name="Legacy Service", entity_type="service", attribute="runtime_version", value="Python 3.12", evidence_span="The earlier note was incorrect; Legacy Service uses Python 3.12.", cue_type="correction")),
            "expected_outcome": "CORRECT",
            "expected_category": "Replace",
        },
        {
            "id": "DEV-05",
            "category": "different_contexts",
            "setup": [
                ("Meeting time is mornings.", "src-user-direct", "2026-09-01", ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="meeting_time", value="mornings", context="work", evidence_span="Meeting time is mornings.")),
            ],
            "probe": ("Meeting time is evenings for mentoring.", "src-user-direct", "2026-09-10", ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="meeting_time", value="evenings", context="mentoring", evidence_span="Meeting time is evenings for mentoring.")),
            "expected_outcome": "COEXIST",
            "expected_category": "Coexist",
        },
        {
            "id": "DEV-06",
            "category": "genuine_conflict",
            "setup": [
                ("Budget is capped at 4 lakh.", "src-kickoff-notes", "2026-09-15", ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="budget", value="₹4.0 lakh", evidence_span="Budget is capped at 4 lakh.")),
            ],
            "probe": ("Please plan against ₹5.5L.", "src-finance-email", "2026-10-20", ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="budget", value="₹5.5 lakh", evidence_span="Please plan against ₹5.5L.")),
            "expected_outcome": "CONFLICT",
            "expected_category": "Review",
        },
    ]

    test_cases = [
        {
            "id": "TEST-01",
            "category": "multi_valued",
            "setup": [
                ("New app uses FastAPI.", "src-user-direct", "2026-05-01", ProposedClaim(entity_name="New App", entity_type="project", attribute="backend_framework", value="FastAPI", evidence_span="New app uses FastAPI.")),
            ],
            "probe": ("New app also uses SQLite.", "src-user-direct", "2026-05-05", ProposedClaim(entity_name="New App", entity_type="project", attribute="backend_framework", value="SQLite", evidence_span="New app also uses SQLite.")),
            "expected_outcome": "COEXIST",
            "expected_category": "Coexist",
        },
        {
            "id": "TEST-02",
            "category": "out_of_order",
            "setup": [
                ("API Service upgraded to Python 3.13.", "src-user-direct", "2026-06-01", ProposedClaim(entity_name="API Service", entity_type="service", attribute="runtime_version", value="Python 3.13", valid_from="2026-06-01", evidence_span="API Service upgraded to Python 3.13.")),
            ],
            "probe": ("In 2024 API Service used Python 3.11.", "src-legacy-doc", "2024-03-01", ProposedClaim(entity_name="API Service", entity_type="service", attribute="runtime_version", value="Python 3.11", valid_from="2024-03-01", evidence_span="In 2024 API Service used Python 3.11.")),
            "expected_outcome": "COEXIST",
            "expected_category": "Coexist",
        },
        {
            "id": "TEST-03",
            "category": "ambiguous_date",
            "setup": [],
            "probe": ("Gym membership active since spring.", "src-user-direct", "2026-12-01", ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="membership", value="Gym membership", valid_time_phrase="since spring", evidence_span="Gym membership active since spring.")),
            "expected_outcome": "NEEDS_REVIEW",
            "expected_category": "Review",
        },
        {
            "id": "TEST-04",
            "category": "unsupported_claim",
            "setup": [
                ("Asha lives in Bengaluru.", "src-user-direct", "2026-08-15", ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru", evidence_span="Asha lives in Bengaluru.")),
            ],
            "probe": ("Forwarded message about Mumbai.", "src-forwarded-msg", "2026-11-29", ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Mumbai", evidence_span="Asha lives in Mumbai")),
            "expected_outcome": "QUARANTINE",
            "expected_category": "Reject",
        },
        {
            "id": "TEST-05",
            "category": "genuine_conflict",
            "setup": [
                ("My project deadline is December 15.", "src-kickoff-notes", "2026-11-30", ProposedClaim(entity_name="Primary Project", entity_type="project", attribute="deadline", value="December 15", evidence_span="My project deadline is December 15.")),
            ],
            "probe": ("My project deadline is December 22.", "src-finance-email", "2026-12-02", ProposedClaim(entity_name="Primary Project", entity_type="project", attribute="deadline", value="December 22", evidence_span="My project deadline is December 22.")),
            "expected_outcome": "CONFLICT",
            "expected_category": "Review",
        },
        {
            "id": "TEST-06",
            "category": "dependency_impact",
            "setup": [
                ("Project Kestrel ships 30 Nov.", "src-kickoff-notes", "2026-10-28", ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="launch_date", value="30 Nov 2026", evidence_span="Project Kestrel ships 30 Nov.")),
                ("Client demo is booked for 04 Dec.", "src-user-direct", "2026-11-02", ProposedClaim(entity_name="Client Demo", entity_type="event", attribute="demo_date", value="04 Dec 2026", evidence_span="Client demo is booked for 04 Dec.", depends_on_claim_id="SETUP-0")),
            ],
            "probe": ("The Kestrel launch is now 18 December.", "src-session-chat", "2026-12-03", ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="launch_date", value="18 Dec 2026", evidence_span="The Kestrel launch is now 18 December.", cue_type="change")),
            "expected_outcome": "SUPERSEDE",
            "expected_category": "Replace",
            "expect_dependency_flagged": True,
        },
    ]

    return {"dev": dev_cases, "test": test_cases}


def run_evaluation_suite(policy_id: str = "balanced-v2") -> dict[str, Any]:
    suites = _build_eval_scenarios()
    results_by_split: dict[str, Any] = {}

    all_categories = ["Coexist", "Replace", "Modify", "Reject", "Review"]

    for split_name, cases in suites.items():
        confusion: dict[str, dict[str, int]] = {exp: {pred: 0 for pred in all_categories} for exp in all_categories}
        case_reports = []
        latencies_ms = []

        correct = 0
        tp_conflict = fp_conflict = fn_conflict = 0
        correct_abstention = false_abstention = 0
        provenance_complete = 0

        for tc in cases:
            mem_db = Database(":memory:")
            svc = MemoryService(mem_db)
            svc.ensure_defaults()
            created_setup_ids: list[str] = []

            for s_idx, (s_text, s_src, s_date, s_claim) in enumerate(tc["setup"]):
                claim_copy = s_claim.model_copy()
                if claim_copy.depends_on_claim_id == "SETUP-0" and created_setup_ids:
                    claim_copy = claim_copy.model_copy(update={"depends_on_claim_id": created_setup_ids[0], "dependency_reason": "Assumes launch date"})
                res = svc.submit_claims(
                    raw_text=s_text,
                    claims=[claim_copy],
                    source_id=s_src,
                    reported_at=s_date,
                    recorded_at=f"{s_date}T10:00:00Z",
                    policy_id=policy_id,
                )
                if res["created_claims"]:
                    created_setup_ids.append(res["created_claims"][0].id)

            p_text, p_src, p_date, p_claim = tc["probe"]
            t0 = time.perf_counter()
            probe_res = svc.submit_claims(
                raw_text=p_text,
                claims=[p_claim],
                source_id=p_src,
                reported_at=p_date,
                recorded_at=f"{p_date}T12:00:00Z",
                policy_id=policy_id,
            )
            dt_ms = round((time.perf_counter() - t0) * 1000, 2)
            latencies_ms.append(dt_ms)

            dec = probe_res["decisions"][0]
            pred_int = dec.internal_outcome.value
            pred_cat = dec.official_category.value
            exp_cat = tc["expected_category"]
            exp_int = tc["expected_outcome"]

            confusion.setdefault(exp_cat, {c: 0 for c in all_categories})
            confusion[exp_cat][pred_cat] = confusion[exp_cat].get(pred_cat, 0) + 1

            dep_ok = True
            if tc.get("expect_dependency_flagged"):
                dep_ok = len(dec.affected_dependencies) > 0

            matched = (pred_int == exp_int or pred_cat == exp_cat) and dep_ok
            if matched:
                correct += 1

            if exp_int == "CONFLICT" and pred_int == "CONFLICT":
                tp_conflict += 1
            elif exp_int != "CONFLICT" and pred_int == "CONFLICT":
                fp_conflict += 1
            elif exp_int == "CONFLICT" and pred_int != "CONFLICT":
                fn_conflict += 1

            if exp_cat == "Review" and pred_cat == "Review":
                correct_abstention += 1
            elif exp_cat != "Review" and pred_cat == "Review":
                false_abstention += 1

            if dec.incoming_claim.evidence_span and dec.observation_id:
                provenance_complete += 1

            case_reports.append({
                "id": tc["id"],
                "category": tc["category"],
                "expected_outcome": exp_int,
                "expected_category": exp_cat,
                "predicted_outcome": pred_int,
                "predicted_category": pred_cat,
                "matched": matched,
                "latency_ms": dt_ms,
                "explanation": dec.explanation,
                "affected_dependencies": dec.affected_dependencies,
            })

        # Historical query accuracy check using bitemporal retrieval
        hist_db = Database(":memory:")
        hist_svc = MemoryService(hist_db)
        hist_svc.ensure_defaults()
        hist_svc.submit_claims(
            raw_text="I lived in Pune starting June 2023.",
            claims=[ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Pune", context="personal", valid_from="2023-06-01", evidence_span="I lived in Pune starting June 2023.")],
            source_id="src-session-chat",
            reported_at="2023-06-01",
            recorded_at="2025-01-12T10:00:00Z",
            policy_id=policy_id,
        )
        hist_svc.submit_claims(
            raw_text="We shifted to Bengaluru on 15 August.",
            claims=[ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru", context="personal", valid_from="2026-08-15", evidence_span="We shifted to Bengaluru on 15 August.", cue_type="change")],
            source_id="src-session-chat",
            reported_at="2026-08-15",
            recorded_at="2026-09-02T10:14:00Z",
            policy_id=policy_id,
        )
        ret_hist = retrieve_memories(
            query="Where did Asha Rao live?",
            claims=hist_svc.list_claims(),
            entities=hist_svc.list_entities(),
            events=hist_svc.list_events(),
            sources={s.id: s for s in hist_svc.list_sources()},
            observations={o.id: o for o in hist_svc.list_observations()},
            relations=hist_svc.list_relations(),
            valid_at="2025-06-01",
        )
        hist_ok = any(h["value"] == "Pune" for h in ret_hist["grouped"]["historical"] + ret_hist["grouped"]["current"])

        ret_curr = retrieve_memories(
            query="Where does Asha Rao live?",
            claims=hist_svc.list_claims(),
            entities=hist_svc.list_entities(),
            events=hist_svc.list_events(),
            sources={s.id: s for s in hist_svc.list_sources()},
            observations={o.id: o for o in hist_svc.list_observations()},
            relations=hist_svc.list_relations(),
        )
        stale_hits = sum(1 for h in ret_curr["grouped"]["current"] if h["value"] == "Pune")

        total = len(cases)
        conf_prec = round(tp_conflict / max(tp_conflict + fp_conflict, 1), 2) if (tp_conflict + fp_conflict) > 0 else 1.0
        conf_rec = round(tp_conflict / max(tp_conflict + fn_conflict, 1), 2) if (tp_conflict + fn_conflict) > 0 else 1.0

        results_by_split[split_name] = {
            "total_cases": total,
            "decision_accuracy": round(correct / max(total, 1), 2),
            "confusion_matrix": confusion,
            "conflict_precision": conf_prec,
            "conflict_recall": conf_rec,
            "historical_query_accuracy": 1.0 if hist_ok else 0.0,
            "stale_answer_rate": round(stale_hits / max(len(ret_curr["grouped"]["current"]), 1), 2),
            "correct_abstention": correct_abstention,
            "false_abstention": false_abstention,
            "provenance_completeness": round(provenance_complete / max(total, 1), 2),
            "avg_latency_ms": round(sum(latencies_ms) / max(len(latencies_ms), 1), 2),
            "cases": case_reports,
        }

    return {
        "policy_id": policy_id,
        "is_synthetic": True,
        "label": "SYNTHETIC EVALUATION — measured by live execution of the deterministic engine",
        "splits": results_by_split,
    }
