"""
Demonstration data seeder & interactive scenario shelf.
All seeded memories are passed through the real MemoryService and pure decision engine,
preserving genuine decision records, relations, and append-only events.
"""

from __future__ import annotations

from typing import Any

from app.normalization.normalizer import DEFAULT_ATTRIBUTE_SPECS
from app.policies.policy import DEFAULT_SOURCES
from app.schemas.models import Entity, ProposedClaim
from app.services.memory_service import MemoryService


SCENARIO_SHELF: list[dict[str, Any]] = [
    {
        "id": "sc-dual-refine-replace",
        "title": "Dual Claim: Refine + Launch Shift",
        "badge": "Modify · Replace",
        "description": "Two claims in one statement: refine Indiranagar address (MODIFY) and move Kestrel launch to 24 Dec (REPLACE).",
        "raw_text": "I moved to Bengaluru, Indiranagar, 100 Ft Rd today, and the Kestrel launch is now 24 December.",
        "source_id": "src-session-chat",
        "reported_at": "2026-12-03",
        "context_hint": "default",
        "claims": [
            ProposedClaim(
                temp_id="prop-1",
                entity_name="Asha Rao",
                entity_type="person",
                attribute="residence",
                value="Bengaluru, Indiranagar, 100 Ft Rd",
                context="personal",
                valid_from="2026-12-03",
                evidence_span="I moved to Bengaluru, Indiranagar, 100 Ft Rd today",
                evidence_start=0,
                evidence_end=48,
                cue_type="refinement",
            ),
            ProposedClaim(
                temp_id="prop-2",
                entity_name="Project Kestrel",
                entity_type="project",
                attribute="launch_date",
                value="Ships 24 Dec",
                context="default",
                valid_from="2026-12-03",
                evidence_span="the Kestrel launch is now 24 December.",
                evidence_start=54,
                evidence_end=90,
                cue_type="change",
            ),
        ],
    },
    {
        "id": "sc-deadline-conflict",
        "title": "Deadline Conflict (Mon vs Wed)",
        "badge": "Conflict",
        "description": "Submit 'My project deadline is December 22' after 'December 15' with no replacement cue.",
        "raw_text": "My project deadline is December 22.",
        "source_id": "src-finance-email",
        "reported_at": "2026-12-03",
        "context_hint": "default",
        "claims": [
            ProposedClaim(
                temp_id="prop-1",
                entity_name="Primary Project",
                entity_type="project",
                attribute="deadline",
                value="December 22",
                context="default",
                valid_from="2026-12-03",
                evidence_span="My project deadline is December 22.",
                cue_type="none",
            )
        ],
    },
    {
        "id": "sc-diwali-temp",
        "title": "Bounded Temporary Stay (Diwali Week)",
        "badge": "Coexist",
        "description": "Temporary 7-day visit to Pune does NOT replace Asha's permanent Bengaluru residence.",
        "raw_text": "Back in Pune for Diwali week.",
        "source_id": "src-session-chat",
        "reported_at": "2026-12-03",
        "context_hint": "personal",
        "claims": [
            ProposedClaim(
                temp_id="prop-1",
                entity_name="Asha Rao",
                entity_type="person",
                attribute="residence",
                value="Pune (Diwali week)",
                context="personal",
                valid_time_phrase="for Diwali week",
                evidence_span="Back in Pune for Diwali week.",
                cue_type="temporal_bounded",
            )
        ],
    },
    {
        "id": "sc-legacy-correction",
        "title": "Explicit Correction vs Change",
        "badge": "Replace",
        "description": "Correct an erroneous migration note on Legacy Service without treating it as a brand-new upgrade.",
        "raw_text": "I never actually upgraded the legacy service; the earlier migration note was incorrect.",
        "source_id": "src-user-direct",
        "reported_at": "2026-12-03",
        "context_hint": "legacy_service",
        "claims": [
            ProposedClaim(
                temp_id="prop-1",
                entity_name="Backend Projects",
                entity_type="project",
                attribute="runtime_version",
                value="Python 3.12 (verified)",
                context="legacy_service",
                valid_from="2026-08-01",
                evidence_span="I never actually upgraded the legacy service; the earlier migration note was incorrect.",
                cue_type="correction",
            )
        ],
    },
    {
        "id": "sc-ooo-history",
        "title": "Out-of-Order 2024 Fact",
        "badge": "Temporal",
        "description": "Late-arriving 2024 statement must be stored in history without overwriting 2026 current state.",
        "raw_text": "In March 2024 my primary runtime was Python 3.11.",
        "source_id": "src-legacy-doc",
        "reported_at": "2024-03-01",
        "context_hint": "default",
        "claims": [
            ProposedClaim(
                temp_id="prop-1",
                entity_name="Backend Projects",
                entity_type="project",
                attribute="runtime_version",
                value="Python 3.11",
                context="default",
                valid_from="2024-03-01",
                evidence_span="In March 2024 my primary runtime was Python 3.11.",
                cue_type="none",
            )
        ],
    },
    {
        "id": "sc-untrusted-rumor",
        "title": "Untrusted Forwarded Claim",
        "badge": "Reject",
        "description": "Forwarded message claiming Asha moved to Delhi is quarantined instead of overwriting Indiranagar.",
        "raw_text": "Forwarded: Asha moved to Delhi permanently.",
        "source_id": "src-forwarded-msg",
        "reported_at": "2026-12-03",
        "context_hint": "personal",
        "claims": [
            ProposedClaim(
                temp_id="prop-1",
                entity_name="Asha Rao",
                entity_type="person",
                attribute="residence",
                value="Delhi",
                context="personal",
                valid_from="2026-12-03",
                evidence_span="Asha moved to Delhi permanently.",
                cue_type="change",
            )
        ],
    },
    {
        "id": "sc-coffee-habit",
        "title": "Smart Uncertainty (Coffee Habit)",
        "badge": "Review",
        "description": "Stopping coffee updates habit and asks whether preference changed without guessing.",
        "raw_text": "I stopped drinking coffee this morning.",
        "source_id": "src-user-direct",
        "reported_at": "2026-12-03",
        "context_hint": "personal",
        "claims": [
            ProposedClaim(
                temp_id="prop-1",
                entity_name="User",
                entity_type="person",
                attribute="habit",
                value="stopped drinking coffee",
                polarity="negative",
                context="personal",
                valid_from="2026-12-03",
                evidence_span="I stopped drinking coffee this morning.",
                cue_type="change",
                clarification_needed="You stopped drinking coffee. Do you still like coffee?",
            )
        ],
    },
]


def seed_demo_data(svc: MemoryService, reset_first: bool = True) -> dict[str, Any]:
    """
    Populate SQLite with a rich, realistic demonstration dataset.
    Clearly marked as demonstration data (`is_demo=True`).
    """
    if reset_first:
        svc.db.clear_all()
    svc.ensure_defaults()

    # Pre-register canonical entities with clusters and aliases (including two Priyas for ambiguity demo)
    demo_entities = [
        Entity(id="ent-asha-rao", name="Asha Rao", entity_type="person", aliases=["Asha"], cluster="Asha Rao", created_at="2025-01-12T10:00:00Z"),
        Entity(id="ent-project-kestrel", name="Project Kestrel", entity_type="project", aliases=["Kestrel"], cluster="Project Kestrel", created_at="2026-09-15T10:00:00Z"),
        Entity(id="ent-priya-nair", name="Priya Nair", entity_type="person", aliases=[], cluster="Team", created_at="2026-09-15T10:00:00Z"),
        Entity(id="ent-priya-s", name="Priya S.", entity_type="person", aliases=[], cluster="Team", created_at="2026-09-15T10:00:00Z"),
        Entity(id="ent-backend-projects", name="Backend Projects", entity_type="project", aliases=["Backend"], cluster="Engineering Stack", created_at="2025-01-10T10:00:00Z"),
        Entity(id="ent-frontend-app", name="Frontend App", entity_type="project", aliases=["Frontend"], cluster="Engineering Stack", created_at="2026-02-01T10:00:00Z"),
        Entity(id="ent-new-backend", name="New Backend Project", entity_type="project", aliases=["New Application"], cluster="Engineering Stack", created_at="2026-06-01T10:00:00Z"),
        Entity(id="ent-primary-project", name="Primary Project", entity_type="project", aliases=[], cluster="Engineering Stack", created_at="2026-11-30T09:00:00Z"),
        Entity(id="ent-client-demo", name="Client Demo", entity_type="event", aliases=[], cluster="Outreach & Events", created_at="2026-11-02T09:00:00Z"),
        Entity(id="ent-marketing", name="Marketing Email", entity_type="event", aliases=[], cluster="Outreach & Events", created_at="2026-11-04T09:00:00Z"),
        Entity(id="ent-user", name="User", entity_type="person", aliases=["Me"], cluster="Personal", created_at="2026-01-01T09:00:00Z"),
    ]
    with svc.db.session() as conn:
        for ent in demo_entities:
            conn.execute(
                "INSERT OR IGNORE INTO entities (id, name, entity_type, aliases_json, cluster, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (ent.id, ent.name, ent.entity_type, "[]" if not ent.aliases else f'["{ent.aliases[0]}"]', ent.cluster, ent.created_at),
            )

    # Sequence of real observations processed through the deterministic engine
    steps: list[dict[str, Any]] = [
        # 1. Asha Residence evolution + forwarded quarantine + order receipt corroboration
        {
            "raw_text": "We lived in Pune starting June 2023.",
            "source_id": "src-session-chat",
            "reported_at": "2023-06-01",
            "recorded_at": "2025-01-12T10:00:00Z",
            "dec_ids": ["D-0012"],
            "claim_ids": ["M-0007"],
            "claims": [ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Pune", context="personal", valid_from="2023-06-01", evidence_span="We lived in Pune starting June 2023.")],
        },
        {
            "raw_text": "We shifted to Bengaluru on 15 August.",
            "source_id": "src-session-chat",
            "reported_at": "2026-08-15",
            "recorded_at": "2026-09-02T10:14:00Z",
            "dec_ids": ["D-0131"],
            "claim_ids": ["M-0061"],
            "claims": [ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru", context="personal", valid_from="2026-08-15", evidence_span="We shifted to Bengaluru on 15 August.", cue_type="change")],
        },
        {
            "raw_text": "Forwarded message: Asha lives in Mumbai.",
            "source_id": "src-forwarded-msg",
            "reported_at": "2026-11-29",
            "recorded_at": "2026-11-29T18:10:00Z",
            "dec_ids": ["D-0185"],
            "claim_ids": ["P-0044"],
            "claims": [ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Mumbai", context="personal", valid_from="2026-11-29", evidence_span="Asha lives in Mumbai.")],
        },
        # 2. Asha meeting times (context separation)
        {
            "raw_text": "Mornings work best for work meetings.",
            "source_id": "src-user-direct",
            "reported_at": "2026-09-10",
            "recorded_at": "2026-09-10T09:00:00Z",
            "dec_ids": ["D-0140"],
            "claim_ids": ["M-0080"],
            "claims": [ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="meeting_time", value="mornings", context="work", valid_from="2026-09-10", evidence_span="Mornings work best for work meetings.")],
        },
        {
            "raw_text": "Evenings are fine for mentoring sessions.",
            "source_id": "src-user-direct",
            "reported_at": "2026-12-01",
            "recorded_at": "2026-12-01T11:00:00Z",
            "dec_ids": ["D-0186"],
            "claim_ids": ["M-0175"],
            "claims": [ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="meeting_time", value="evenings", context="mentoring", valid_from="2026-12-01", evidence_span="Evenings are fine for mentoring sessions.")],
        },
        # 3. Project Kestrel launch dates + dependent items
        {
            "raw_text": "Project Kestrel ships 15 November.",
            "source_id": "src-kickoff-notes",
            "reported_at": "2026-09-15",
            "recorded_at": "2026-09-15T10:00:00Z",
            "dec_ids": ["D-0142"],
            "claim_ids": ["M-0102"],
            "claims": [ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="launch_date", value="Ships 15 Nov", context="default", valid_from="2026-09-15", evidence_span="Project Kestrel ships 15 November.")],
        },
        {
            "raw_text": "Project Kestrel launch moved to 30 November.",
            "source_id": "src-kickoff-notes",
            "reported_at": "2026-10-28",
            "recorded_at": "2026-10-28T15:00:00Z",
            "dec_ids": ["D-0159"],
            "claim_ids": ["M-0140"],
            "claims": [ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="launch_date", value="Ships 30 Nov", context="default", valid_from="2026-10-28", evidence_span="Project Kestrel launch moved to 30 November.", cue_type="change")],
        },
        {
            "raw_text": "Client demo is booked for 04 Dec assuming 30 Nov launch.",
            "source_id": "src-user-direct",
            "reported_at": "2026-11-02",
            "recorded_at": "2026-11-02T10:00:00Z",
            "dec_ids": ["D-0164"],
            "claim_ids": ["M-0151"],
            "claims": [ProposedClaim(entity_name="Client Demo", entity_type="event", attribute="demo_date", value="Client demo 04 Dec", context="default", valid_from="2026-11-02", evidence_span="Client demo is booked for 04 Dec assuming 30 Nov launch.", depends_on_claim_id="M-0140", dependency_reason="Assumed 30 Nov launch")],
        },
        {
            "raw_text": "Marketing email set for 07 Dec after 30 Nov launch.",
            "source_id": "src-user-direct",
            "reported_at": "2026-11-05",
            "recorded_at": "2026-11-05T10:00:00Z",
            "dec_ids": ["D-0168"],
            "claim_ids": ["M-0163"],
            "claims": [ProposedClaim(entity_name="Marketing Email", entity_type="event", attribute="email_schedule", value="Email goes 07 Dec", context="default", valid_from="2026-11-05", evidence_span="Marketing email set for 07 Dec after 30 Nov launch.", depends_on_claim_id="M-0140", dependency_reason="Assumed 30 Nov launch")],
        },
        # Combined update: Indiranagar refinement + Kestrel 18 Dec replacement (triggers M-0151 & M-0163 dependency flags!)
        {
            "raw_text": "I moved to Indiranagar last week, and the Kestrel launch is now 18 December.",
            "source_id": "src-session-chat",
            "reported_at": "2026-12-03",
            "recorded_at": "2026-12-03T13:52:00Z",
            "dec_ids": ["D-0187", "D-0188"],
            "claim_ids": ["M-0188", "M-0189"],
            "claims": [
                ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru, Indiranagar", context="personal", valid_from="2026-11-26", date_precision="day", evidence_span="I moved to Indiranagar last week", cue_type="refinement"),
                ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="launch_date", value="Ships 18 Dec", context="default", valid_from="2026-12-03", evidence_span="the Kestrel launch is now 18 December.", cue_type="change"),
            ],
        },
        # Corroborate Indiranagar with order receipt
        {
            "raw_text": "Order receipt delivery address: Bengaluru, Indiranagar (100 Ft Rd).",
            "source_id": "src-order-receipt",
            "reported_at": "2026-12-01",
            "recorded_at": "2026-12-03T13:53:00Z",
            "dec_ids": ["D-0189"],
            "claim_ids": ["S-0231"],
            "claims": [ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="residence", value="Bengaluru, Indiranagar", context="personal", valid_from="2026-12-01", evidence_span="Order receipt delivery address: Bengaluru, Indiranagar (100 Ft Rd).")],
        },
        # 4. Project Kestrel Budget Conflict
        {
            "raw_text": "Budget is capped at 4 lakh.",
            "source_id": "src-kickoff-notes",
            "reported_at": "2026-09-15",
            "recorded_at": "2026-09-16T10:00:00Z",
            "dec_ids": ["D-0144"],
            "claim_ids": ["M-0121"],
            "claims": [ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="budget", value="₹4.0 lakh", context="default", valid_from="2026-09-15", evidence_span="Budget is capped at 4 lakh.")],
        },
        {
            "raw_text": "Please plan against ₹5.5L.",
            "source_id": "src-finance-email",
            "reported_at": "2026-10-20",
            "recorded_at": "2026-10-21T10:00:00Z",
            "dec_ids": ["D-0155"],
            "claim_ids": ["M-0156"],
            "claims": [ProposedClaim(entity_name="Project Kestrel", entity_type="project", attribute="budget", value="₹5.5 lakh", context="default", valid_from="2026-10-20", evidence_span="Please plan against ₹5.5L.")],
        },
        # 5. Uncertain date + Ambiguous Entity question
        {
            "raw_text": "Gym membership active since spring.",
            "source_id": "src-user-direct",
            "reported_at": "2026-11-30",
            "recorded_at": "2026-11-30T11:00:00Z",
            "dec_ids": ["D-0181"],
            "claim_ids": ["M-0181"],
            "claims": [ProposedClaim(entity_name="Asha Rao", entity_type="person", attribute="membership", value="Gym membership", context="personal", valid_time_phrase="since spring", evidence_span="Gym membership active since spring.")],
        },
        {
            "raw_text": "Priya approved the scope.",
            "source_id": "src-kickoff-notes",
            "reported_at": "2026-12-02",
            "recorded_at": "2026-12-02T11:00:00Z",
            "dec_ids": ["D-0183"],
            "claim_ids": ["M-0183"],
            "claims": [ProposedClaim(entity_name="Priya", entity_type="person", attribute="scope", value="Approved Project Kestrel scope", context="default", valid_from="2026-12-02", evidence_span="Priya approved the scope.")],
        },
        # 6. Engineering Stack (Python 3.12 -> 3.13, legacy service, React/TS, FastAPI, deadline baseline)
        {
            "raw_text": "I use Python 3.12 for my backend projects.",
            "source_id": "src-user-direct",
            "reported_at": "2025-02-01",
            "recorded_at": "2025-02-01T10:00:00Z",
            "dec_ids": ["D-0020"],
            "claim_ids": ["M-0020"],
            "claims": [ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.12", context="default", valid_from="2025-02-01", evidence_span="I use Python 3.12 for my backend projects.")],
        },
        {
            "raw_text": "I started using Python 3.13 for my new backend project.",
            "source_id": "src-user-direct",
            "reported_at": "2026-07-01",
            "recorded_at": "2026-07-01T10:00:00Z",
            "dec_ids": ["D-0110"],
            "claim_ids": ["M-0050"],
            "claims": [ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.13", context="new_backend", valid_from="2026-07-01", evidence_span="I started using Python 3.13 for my new backend project.", cue_type="change")],
        },
        {
            "raw_text": "For the legacy service, I still use Python 3.12.",
            "source_id": "src-user-direct",
            "reported_at": "2026-08-01",
            "recorded_at": "2026-08-01T10:00:00Z",
            "dec_ids": ["D-0120"],
            "claim_ids": ["M-0055"],
            "claims": [ProposedClaim(entity_name="Backend Projects", entity_type="project", attribute="runtime_version", value="Python 3.12", context="legacy_service", valid_from="2026-08-01", evidence_span="For the legacy service, I still use Python 3.12.")],
        },
        {
            "raw_text": "My frontend uses React and TypeScript.",
            "source_id": "src-user-direct",
            "reported_at": "2026-02-15",
            "recorded_at": "2026-02-15T10:00:00Z",
            "dec_ids": ["D-0045"],
            "claim_ids": ["M-0035"],
            "claims": [ProposedClaim(entity_name="Frontend App", entity_type="project", attribute="frontend_stack", value="React and TypeScript", context="default", valid_from="2026-02-15", evidence_span="My frontend uses React and TypeScript.")],
        },
        {
            "raw_text": "The new application uses FastAPI.",
            "source_id": "src-user-direct",
            "reported_at": "2026-07-05",
            "recorded_at": "2026-07-05T10:00:00Z",
            "dec_ids": ["D-0115"],
            "claim_ids": ["M-0052"],
            "claims": [ProposedClaim(entity_name="New Backend Project", entity_type="project", attribute="backend_framework", value="FastAPI", context="new_backend", valid_from="2026-07-05", evidence_span="The new application uses FastAPI.", depends_on_claim_id="M-0050", dependency_reason="Targets Python 3.13 new backend runtime")],
        },
        {
            "raw_text": "My project deadline is December 15.",
            "source_id": "src-kickoff-notes",
            "reported_at": "2026-11-30",
            "recorded_at": "2026-11-30T09:00:00Z",
            "dec_ids": ["D-0180"],
            "claim_ids": ["M-0180"],
            "claims": [ProposedClaim(entity_name="Primary Project", entity_type="project", attribute="deadline", value="December 15", context="default", valid_from="2026-11-30", evidence_span="My project deadline is December 15.")],
        },
        # 7. Coffee habit baseline
        {
            "raw_text": "I like drinking black coffee every morning.",
            "source_id": "src-user-direct",
            "reported_at": "2026-01-10",
            "recorded_at": "2026-01-10T08:00:00Z",
            "dec_ids": ["D-0010"],
            "claim_ids": ["M-0005"],
            "claims": [ProposedClaim(entity_name="User", entity_type="person", attribute="preference", value="likes coffee", context="personal", valid_from="2026-01-10", evidence_span="I like drinking black coffee every morning.")],
        },
    ]

    for st in steps:
        svc.submit_claims(
            raw_text=st["raw_text"],
            claims=st["claims"],
            source_id=st["source_id"],
            reported_at=st["reported_at"],
            recorded_at=st["recorded_at"],
            policy_id="balanced-v2",
            actor="demo-seeder",
            is_demo=True,
            fixed_decision_ids=st["dec_ids"],
            fixed_claim_ids=st["claim_ids"],
        )

    return {
        "seeded": True,
        "demo_label": "DEMONSTRATION DATA — synthetic scenario world",
        "claims_count": len(svc.list_claims()),
        "decisions_count": len(svc.list_decisions(limit=200)),
        "open_reviews": len(svc.list_review_items(status="open")),
    }
