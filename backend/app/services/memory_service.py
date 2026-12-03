"""
MemoryService: persistence, append-only event log, pure engine invocation,
and human review resolution.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from app.database.db import Database, db as default_db, json_loads
from app.engine.decision_engine import DecisionContext, DecisionEvaluation, MemoryStateSnapshot, evaluate_claim
from app.normalization.normalizer import DEFAULT_ATTRIBUTE_SPECS, normalize_attribute_name, slugify_entity_id
from app.policies.policy import DEFAULT_SOURCES, get_policy
from app.schemas.models import (
    AttributeSpec,
    Cardinality,
    ClaimStatus,
    ClaimVersion,
    ConfidenceComponent,
    ConfidenceLevel,
    DatePrecision,
    DecisionRecord,
    DependencyLink,
    Entity,
    EventRecord,
    EventType,
    ExtractionRun,
    InternalOutcome,
    Observation,
    OfficialCategory,
    ProposedClaim,
    Relation,
    RelationType,
    ReviewItem,
    ReviewItemType,
    ReviewResolveRequest,
    ReviewStatus,
    Source,
    TrustTier,
)
from app.temporal.parser import prev_day_iso


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class MemoryService:
    def __init__(self, database: Database | None = None) -> None:
        self.db = database or default_db

    def ensure_defaults(self) -> None:
        """Seed default sources and attribute vocabulary if empty."""
        with self.db.session() as conn:
            src_cnt = conn.execute("SELECT COUNT(*) FROM sources").fetchone()[0]
            if src_cnt == 0:
                for s in DEFAULT_SOURCES:
                    conn.execute(
                        "INSERT INTO sources (id, name, source_type, trust_tier, metadata_json) VALUES (?, ?, ?, ?, ?)",
                        (s["id"], s["name"], s["source_type"], s["trust_tier"], json.dumps(s["metadata"])),
                    )
            attr_cnt = conn.execute("SELECT COUNT(*) FROM attribute_specs").fetchone()[0]
            if attr_cnt == 0:
                for a in DEFAULT_ATTRIBUTE_SPECS:
                    conn.execute(
                        """INSERT INTO attribute_specs
                           (name, cardinality, kind, change_cues_json, correction_cues_json,
                            closes_attributes_json, freshness_days, implication_warning, description)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            a.name,
                            a.cardinality.value,
                            a.kind.value,
                            json.dumps(a.change_cues),
                            json.dumps(a.correction_cues),
                            json.dumps(a.closes_attributes),
                            a.freshness_days,
                            a.implication_warning,
                            a.description,
                        ),
                    )

    # --- Readers ---

    def list_sources(self) -> list[Source]:
        self.ensure_defaults()
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM sources ORDER BY id").fetchall()
        return [
            Source(
                id=r["id"],
                name=r["name"],
                source_type=r["source_type"],
                trust_tier=TrustTier(r["trust_tier"]),
                metadata=json_loads(r["metadata_json"], {}),
            )
            for r in rows
        ]

    def list_attributes(self) -> list[AttributeSpec]:
        self.ensure_defaults()
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM attribute_specs ORDER BY name").fetchall()
        return [
            AttributeSpec(
                name=r["name"],
                cardinality=Cardinality(r["cardinality"]),
                kind=r["kind"],
                change_cues=json_loads(r["change_cues_json"], []),
                correction_cues=json_loads(r["correction_cues_json"], []),
                closes_attributes=json_loads(r["closes_attributes_json"], []),
                freshness_days=r["freshness_days"],
                implication_warning=r["implication_warning"],
                description=r["description"],
            )
            for r in rows
        ]

    def list_entities(self) -> list[Entity]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM entities ORDER BY name").fetchall()
        return [
            Entity(
                id=r["id"],
                name=r["name"],
                entity_type=r["entity_type"],
                aliases=json_loads(r["aliases_json"], []),
                cluster=r["cluster"],
                created_at=r["created_at"],
            )
            for r in rows
        ]

    def list_observations(self) -> list[Observation]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM observations ORDER BY recorded_at DESC").fetchall()
        return [
            Observation(
                id=r["id"],
                raw_text=r["raw_text"],
                source_id=r["source_id"],
                reported_at=r["reported_at"],
                recorded_at=r["recorded_at"],
                entered_by=r["entered_by"],
                context_hint=r["context_hint"],
                is_demo=bool(r["is_demo"]),
            )
            for r in rows
        ]

    def list_claims(self) -> list[ClaimVersion]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM claim_versions ORDER BY recorded_at ASC, rowid ASC").fetchall()
        return [self._row_to_claim(r) for r in rows]

    def get_claim(self, claim_id: str) -> Optional[ClaimVersion]:
        with self.db.session() as conn:
            r = conn.execute("SELECT * FROM claim_versions WHERE id = ?", (claim_id,)).fetchone()
        return self._row_to_claim(r) if r else None

    def _row_to_claim(self, r: Any) -> ClaimVersion:
        comps = [ConfidenceComponent(**c) for c in json_loads(r["confidence_components_json"], [])]
        return ClaimVersion(
            id=r["id"],
            claim_group_id=r["claim_group_id"],
            version=r["version"],
            entity_id=r["entity_id"],
            entity_name=r["entity_name"],
            attribute=r["attribute"],
            value=r["value"],
            polarity=r["polarity"],
            context=r["context"],
            valid_from=r["valid_from"],
            valid_to=r["valid_to"],
            date_precision=DatePrecision(r["date_precision"]),
            valid_time_uncertain=bool(r["valid_time_uncertain"]),
            observation_id=r["observation_id"],
            evidence_span=r["evidence_span"],
            evidence_start=r["evidence_start"],
            evidence_end=r["evidence_end"],
            source_id=r["source_id"],
            status=ClaimStatus(r["status"]),
            confidence_label=ConfidenceLevel(r["confidence_label"]),
            confidence_score=r["confidence_score"],
            confidence_components=comps,
            recorded_at=r["recorded_at"],
            is_demo=bool(r["is_demo"]),
        )

    def list_relations(self) -> list[Relation]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM relations ORDER BY created_at ASC").fetchall()
        return [
            Relation(
                id=r["id"],
                source_claim_id=r["source_claim_id"],
                target_claim_id=r["target_claim_id"],
                relation_type=RelationType(r["relation_type"]),
                decision_id=r["decision_id"],
                reason=r["reason"],
                evidence_quote=r["evidence_quote"],
                created_at=r["created_at"],
            )
            for r in rows
        ]

    def list_dependency_links(self) -> list[DependencyLink]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM dependency_links ORDER BY created_at ASC").fetchall()
        return [
            DependencyLink(
                id=r["id"],
                dependent_claim_id=r["dependent_claim_id"],
                depends_on_claim_id=r["depends_on_claim_id"],
                dependency_reason=r["dependency_reason"],
                flagged=bool(r["flagged"]),
                created_at=r["created_at"],
            )
            for r in rows
        ]

    def list_events(self) -> list[EventRecord]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM events ORDER BY seq ASC").fetchall()
        return [
            EventRecord(
                id=r["id"],
                event_type=EventType(r["event_type"]),
                affected_claim_ids=json_loads(r["affected_claim_ids_json"], []),
                recorded_at=r["recorded_at"],
                actor=r["actor"],
                policy_id=r["policy_id"],
                decision_id=r["decision_id"],
                payload=json_loads(r["payload_json"], {}),
            )
            for r in rows
        ]

    def list_decisions(self, limit: int = 50) -> list[DecisionRecord]:
        with self.db.session() as conn:
            rows = conn.execute("SELECT * FROM decision_records ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        return [self._row_to_decision(r) for r in rows]

    def get_decision(self, decision_id: str) -> Optional[DecisionRecord]:
        with self.db.session() as conn:
            r = conn.execute("SELECT * FROM decision_records WHERE id = ?", (decision_id,)).fetchone()
        return self._row_to_decision(r) if r else None

    def _row_to_decision(self, r: Any) -> DecisionRecord:
        return DecisionRecord(
            id=r["id"],
            observation_id=r["observation_id"],
            incoming_claim=ProposedClaim(**json_loads(r["incoming_claim_json"], {})),
            candidates=json_loads(r["candidates_json"], []),
            comparison=json_loads(r["comparison_json"], []),
            rules_fired=json_loads(r["rules_fired_json"], []),
            temporal_analysis=json_loads(r["temporal_analysis_json"], {}),
            context_analysis=json_loads(r["context_analysis_json"], {}),
            confidence=json_loads(r["confidence_json"], {}),
            internal_outcome=InternalOutcome(r["internal_outcome"]),
            official_category=OfficialCategory(r["official_category"]),
            explanation=r["explanation"],
            state_diff=json_loads(r["state_diff_json"], []),
            affected_dependencies=json_loads(r["affected_dependencies_json"], []),
            policy_id=r["policy_id"],
            created_at=r["created_at"],
            stages=json_loads(r["stages_json"], []),
        )

    def list_review_items(self, status: Optional[str] = None) -> list[ReviewItem]:
        with self.db.session() as conn:
            if status:
                rows = conn.execute(
                    "SELECT * FROM review_ledger WHERE status = ? ORDER BY created_at DESC",
                    (status,),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM review_ledger ORDER BY created_at DESC").fetchall()
        return [
            ReviewItem(
                id=r["id"],
                item_type=ReviewItemType(r["item_type"]),
                reason=r["reason"],
                question=r["question"],
                affected_claim_ids=json_loads(r["affected_claim_ids_json"], []),
                decision_id=r["decision_id"],
                status=ReviewStatus(r["status"]),
                resolution=json_loads(r["resolution_json"], None),
                urgency=r["urgency"],
                created_at=r["created_at"],
                resolved_at=r["resolved_at"],
            )
            for r in rows
        ]

    def build_snapshot(self) -> MemoryStateSnapshot:
        self.ensure_defaults()
        return MemoryStateSnapshot(
            entities=tuple(self.list_entities()),
            attributes={a.name: a for a in self.list_attributes()},
            sources={s.id: s for s in self.list_sources()},
            claims=tuple(self.list_claims()),
            dependency_links=tuple(self.list_dependency_links()),
        )

    # --- Writers ---

    def create_observation(
        self,
        raw_text: str,
        source_id: str,
        reported_at: Optional[str] = None,
        recorded_at: Optional[str] = None,
        entered_by: str = "user",
        context_hint: Optional[str] = None,
        is_demo: bool = False,
        obs_id: Optional[str] = None,
    ) -> Observation:
        self.ensure_defaults()
        rec_ts = recorded_at or _now_iso()
        rep_ts = reported_at or rec_ts[:10]
        oid = obs_id or _new_id("obs")
        obs = Observation(
            id=oid,
            raw_text=raw_text,
            source_id=source_id,
            reported_at=rep_ts,
            recorded_at=rec_ts,
            entered_by=entered_by,
            context_hint=context_hint,
            is_demo=is_demo,
        )
        with self.db.session() as conn:
            conn.execute(
                """INSERT INTO observations
                   (id, raw_text, source_id, reported_at, recorded_at, entered_by, context_hint, is_demo)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (obs.id, obs.raw_text, obs.source_id, obs.reported_at, obs.recorded_at, obs.entered_by, obs.context_hint, int(obs.is_demo)),
            )
            self._append_event_conn(
                conn,
                event_type=EventType.OBSERVATION_CREATED,
                affected_claim_ids=[],
                recorded_at=rec_ts,
                actor=entered_by,
                policy_id="system",
                payload={"observation_id": obs.id, "source_id": source_id},
            )
        return obs

    def record_extraction_run(
        self,
        observation_id: str,
        provider: str,
        model: str,
        proposals: list[ProposedClaim],
        validation: dict[str, Any],
        created_at: Optional[str] = None,
    ) -> ExtractionRun:
        run = ExtractionRun(
            id=_new_id("ext"),
            observation_id=observation_id,
            provider=provider,
            model=model,
            proposals=proposals,
            validation_results=validation,
            created_at=created_at or _now_iso(),
        )
        with self.db.session() as conn:
            conn.execute(
                """INSERT INTO extraction_runs
                   (id, observation_id, provider, model, proposals_json, validation_json, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    run.id,
                    run.observation_id,
                    run.provider,
                    run.model,
                    json.dumps([p.model_dump() for p in proposals]),
                    json.dumps(validation),
                    run.created_at,
                ),
            )
        return run

    def submit_claims(
        self,
        raw_text: str,
        claims: list[ProposedClaim],
        source_id: str = "src-user-direct",
        reported_at: Optional[str] = None,
        recorded_at: Optional[str] = None,
        context_hint: Optional[str] = None,
        policy_id: str = "balanced-v2",
        observation_id: Optional[str] = None,
        preview_only: bool = False,
        send_to_review: bool = False,
        actor: str = "user",
        is_demo: bool = False,
        fixed_decision_ids: Optional[list[str]] = None,
        fixed_claim_ids: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        """Run claims sequentially through the pure decision engine and optionally commit to SQLite."""
        self.ensure_defaults()
        policy = get_policy(policy_id)
        rec_ts = recorded_at or _now_iso()
        rep_ts = reported_at or rec_ts[:10]

        if observation_id:
            with self.db.session() as conn:
                row = conn.execute("SELECT * FROM observations WHERE id = ?", (observation_id,)).fetchone()
            if row is not None:
                obs = Observation(
                    id=row["id"],
                    raw_text=row["raw_text"],
                    source_id=row["source_id"],
                    reported_at=row["reported_at"],
                    recorded_at=row["recorded_at"],
                    entered_by=row["entered_by"],
                    context_hint=row["context_hint"],
                    is_demo=bool(row["is_demo"]),
                )
                raw_text = obs.raw_text
                source_id = obs.source_id
                rep_ts = obs.reported_at
            elif not preview_only:
                obs = self.create_observation(raw_text, source_id, rep_ts, rec_ts, actor, context_hint, is_demo=is_demo, obs_id=observation_id)
            else:
                obs = Observation(
                    id=observation_id,
                    raw_text=raw_text,
                    source_id=source_id,
                    reported_at=rep_ts,
                    recorded_at=rec_ts,
                    entered_by=actor,
                    context_hint=context_hint,
                    is_demo=is_demo,
                )
        elif not preview_only:
            obs = self.create_observation(raw_text, source_id, rep_ts, rec_ts, actor, context_hint, is_demo=is_demo)
        else:
            obs = Observation(
                id="preview-obs",
                raw_text=raw_text,
                source_id=source_id,
                reported_at=rep_ts,
                recorded_at=rec_ts,
                entered_by=actor,
                context_hint=context_hint,
                is_demo=is_demo,
            )

        decisions: list[DecisionRecord] = []
        created_claims: list[ClaimVersion] = []
        created_reviews: list[ReviewItem] = []

        for idx, proposal in enumerate(claims):
            snapshot = self.build_snapshot()
            eval_res = evaluate_claim(
                snapshot,
                proposal,
                policy,
                DecisionContext(
                    raw_text=raw_text,
                    source_id=source_id,
                    reported_at=rep_ts,
                    recorded_at=rec_ts,
                    human_confirmed=True,
                    actor=actor,
                ),
            )
            dec_id = (fixed_decision_ids[idx] if fixed_decision_ids and idx < len(fixed_decision_ids) else _new_id("D"))
            new_claim_id = (fixed_claim_ids[idx] if fixed_claim_ids and idx < len(fixed_claim_ids) else _new_id("M"))

            if preview_only:
                decisions.append(
                    self._evaluation_to_decision_record(dec_id, obs.id, eval_res, policy.id, rec_ts)
                )
                continue

            if send_to_review:
                # Queue proposal in Review Center without mutating established memories
                with self.db.session() as conn:
                    rev_id = _new_id("rev")
                    affected = list(eval_res.target_claim_ids)
                    rev = ReviewItem(
                        id=rev_id,
                        item_type=ReviewItemType.CLARIFICATION_QUESTION,
                        reason=f"User sent '{eval_res.normalized_claim.entity_name} · {eval_res.normalized_claim.attribute}: {eval_res.normalized_claim.value}' to review before commit ({eval_res.official_category.value}).",
                        question=f"Confirm applying '{eval_res.normalized_claim.value}' ({eval_res.internal_outcome.value})?",
                        affected_claim_ids=affected,
                        decision_id=dec_id,
                        status=ReviewStatus.OPEN,
                        urgency="medium",
                        created_at=rec_ts,
                    )
                    conn.execute(
                        """INSERT INTO review_ledger
                           (id, item_type, reason, question, affected_claim_ids_json, decision_id, status, resolution_json, urgency, created_at, resolved_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)""",
                        (rev.id, rev.item_type.value, rev.reason, rev.question, json.dumps(rev.affected_claim_ids), dec_id, rev.status.value, rev.urgency, rec_ts),
                    )
                    self._append_event_conn(
                        conn,
                        EventType.REVIEW_CREATED,
                        rev.affected_claim_ids,
                        rec_ts,
                        actor,
                        policy.id,
                        dec_id,
                        {"review_id": rev.id, "sent_from_challenge": True},
                    )
                decisions.append(self._evaluation_to_decision_record(dec_id, obs.id, eval_res, policy.id, rec_ts))
                created_reviews.append(rev)
                continue

            committed_claim, reviews = self._commit_evaluation(
                dec_id=dec_id,
                new_claim_id=new_claim_id,
                obs=obs,
                eval_res=eval_res,
                policy_id=policy.id,
                recorded_at=rec_ts,
                actor=actor,
                is_demo=is_demo,
            )
            decisions.append(self._evaluation_to_decision_record(dec_id, obs.id, eval_res, policy.id, rec_ts))
            if committed_claim:
                created_claims.append(committed_claim)
            created_reviews.extend(reviews)

        return {
            "observation": obs,
            "preview_only": preview_only,
            "decisions": decisions,
            "created_claims": created_claims,
            "created_reviews": created_reviews,
        }

    def _evaluation_to_decision_record(
        self,
        dec_id: str,
        observation_id: str,
        ev: DecisionEvaluation,
        policy_id: str,
        created_at: str,
    ) -> DecisionRecord:
        return DecisionRecord(
            id=dec_id,
            observation_id=observation_id,
            incoming_claim=ev.normalized_claim,
            candidates=ev.candidates,
            comparison=ev.comparison,
            rules_fired=ev.rules_fired,
            temporal_analysis=ev.temporal_analysis,
            context_analysis=ev.context_analysis,
            confidence=ev.confidence,
            internal_outcome=ev.internal_outcome,
            official_category=ev.official_category,
            explanation=ev.explanation,
            state_diff=ev.state_diff,
            affected_dependencies=ev.affected_dependencies,
            policy_id=policy_id,
            created_at=created_at,
            stages=ev.stages,
        )

    def _commit_evaluation(
        self,
        dec_id: str,
        new_claim_id: str,
        obs: Observation,
        eval_res: DecisionEvaluation,
        policy_id: str,
        recorded_at: str,
        actor: str,
        is_demo: bool,
    ) -> tuple[Optional[ClaimVersion], list[ReviewItem]]:
        norm = eval_res.normalized_claim
        outcome = eval_res.internal_outcome
        created_reviews: list[ReviewItem] = []

        with self.db.session() as conn:
            # Resolve or create Entity
            if eval_res.resolved_entity:
                ent = eval_res.resolved_entity
            else:
                ent_id = slugify_entity_id(norm.entity_name)
                existing_ent = conn.execute("SELECT * FROM entities WHERE id = ?", (ent_id,)).fetchone()
                if existing_ent:
                    ent = Entity(
                        id=existing_ent["id"],
                        name=existing_ent["name"],
                        entity_type=existing_ent["entity_type"],
                        aliases=json_loads(existing_ent["aliases_json"], []),
                        cluster=existing_ent["cluster"],
                        created_at=existing_ent["created_at"],
                    )
                else:
                    cluster = "People" if norm.entity_type == "person" else ("Projects & Services" if norm.entity_type in {"project", "service"} else "General")
                    ent = Entity(
                        id=ent_id,
                        name=norm.entity_name.strip(),
                        entity_type=norm.entity_type,
                        aliases=[],
                        cluster=cluster,
                        created_at=recorded_at,
                    )
                    conn.execute(
                        "INSERT INTO entities (id, name, entity_type, aliases_json, cluster, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                        (ent.id, ent.name, ent.entity_type, "[]", ent.cluster, ent.created_at),
                    )

            # Determine claim_group_id and version
            existing_versions = conn.execute(
                "SELECT id, claim_group_id, version FROM claim_versions WHERE entity_id = ? AND attribute = ? AND context = ? ORDER BY version DESC",
                (ent.id, norm.attribute, norm.context),
            ).fetchall()
            if existing_versions:
                claim_group_id = existing_versions[0]["claim_group_id"]
                next_version = existing_versions[0]["version"] + 1
            else:
                claim_group_id = _new_id("grp")
                next_version = 1

            # Determine claim status
            if outcome == InternalOutcome.QUARANTINE:
                initial_status = ClaimStatus.QUARANTINED
            elif outcome == InternalOutcome.CONFLICT:
                initial_status = ClaimStatus.DISPUTED
            else:
                initial_status = ClaimStatus.CURRENT

            committed_claim: Optional[ClaimVersion] = None

            # CORROBORATE adds relation + event without duplicating ClaimVersion
            if outcome == InternalOutcome.CORROBORATE and eval_res.target_claim_ids:
                target_id = eval_res.target_claim_ids[0]
                rel_id = _new_id("rel")
                conn.execute(
                    """INSERT INTO relations (id, source_claim_id, target_claim_id, relation_type, decision_id, reason, evidence_quote, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (rel_id, target_id, target_id, RelationType.CORROBORATED_BY.value, dec_id, eval_res.explanation, norm.evidence_span, recorded_at),
                )
                self._append_event_conn(
                    conn,
                    EventType.CLAIM_CORROBORATED,
                    [target_id],
                    recorded_at,
                    actor,
                    policy_id,
                    dec_id,
                    {"claim_id": target_id, "observation_id": obs.id, "evidence_span": norm.evidence_span},
                )
            else:
                committed_claim = ClaimVersion(
                    id=new_claim_id,
                    claim_group_id=claim_group_id,
                    version=next_version,
                    entity_id=ent.id,
                    entity_name=ent.name,
                    attribute=norm.attribute,
                    value=norm.value,
                    polarity=norm.polarity,
                    context=norm.context,
                    valid_from=norm.valid_from,
                    valid_to=norm.valid_to,
                    date_precision=norm.date_precision,
                    valid_time_uncertain=norm.valid_time_uncertain,
                    observation_id=obs.id,
                    evidence_span=norm.evidence_span,
                    evidence_start=norm.evidence_start,
                    evidence_end=norm.evidence_end,
                    source_id=obs.source_id,
                    status=initial_status,
                    confidence_label=eval_res.confidence.overall,
                    confidence_score=eval_res.confidence.score,
                    confidence_components=eval_res.confidence.components,
                    recorded_at=recorded_at,
                    is_demo=is_demo,
                )
                conn.execute(
                    """INSERT INTO claim_versions
                       (id, claim_group_id, version, entity_id, entity_name, attribute, value, polarity, context,
                        valid_from, valid_to, date_precision, valid_time_uncertain, observation_id, evidence_span,
                        evidence_start, evidence_end, source_id, status, confidence_label, confidence_score,
                        confidence_components_json, recorded_at, is_demo)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        committed_claim.id,
                        committed_claim.claim_group_id,
                        committed_claim.version,
                        committed_claim.entity_id,
                        committed_claim.entity_name,
                        committed_claim.attribute,
                        committed_claim.value,
                        committed_claim.polarity,
                        committed_claim.context,
                        committed_claim.valid_from,
                        committed_claim.valid_to,
                        committed_claim.date_precision.value,
                        int(committed_claim.valid_time_uncertain),
                        committed_claim.observation_id,
                        committed_claim.evidence_span,
                        committed_claim.evidence_start,
                        committed_claim.evidence_end,
                        committed_claim.source_id,
                        committed_claim.status.value,
                        committed_claim.confidence_label.value,
                        committed_claim.confidence_score,
                        json.dumps([c.model_dump() for c in committed_claim.confidence_components]),
                        committed_claim.recorded_at,
                        int(committed_claim.is_demo),
                    ),
                )

                self._append_event_conn(
                    conn,
                    EventType.CLAIM_QUARANTINED if outcome == InternalOutcome.QUARANTINE else EventType.CLAIM_ADDED,
                    [committed_claim.id],
                    recorded_at,
                    actor,
                    policy_id,
                    dec_id,
                    {"claim_id": committed_claim.id, "initial_status": initial_status.value},
                )

                # Explicit dependency link declared by claim
                if norm.depends_on_claim_id:
                    dep_link_id = _new_id("dep")
                    conn.execute(
                        """INSERT INTO dependency_links (id, dependent_claim_id, depends_on_claim_id, dependency_reason, flagged, created_at)
                           VALUES (?, ?, ?, ?, 0, ?)""",
                        (dep_link_id, committed_claim.id, norm.depends_on_claim_id, norm.dependency_reason or "Explicit dependency", recorded_at),
                    )
                    conn.execute(
                        """INSERT INTO relations (id, source_claim_id, target_claim_id, relation_type, decision_id, reason, evidence_quote, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                        (_new_id("rel"), committed_claim.id, norm.depends_on_claim_id, RelationType.DEPENDS_ON.value, dec_id, norm.dependency_reason or "Explicit dependency", norm.evidence_span, recorded_at),
                    )

                # Apply transition relations and materialized status updates
                if outcome in {InternalOutcome.SUPERSEDE, InternalOutcome.CORRECT, InternalOutcome.REFINE} and eval_res.target_claim_ids:
                    for tid in eval_res.target_claim_ids:
                        if eval_res.closed_valid_to:
                            conn.execute(
                                "UPDATE claim_versions SET status = ?, valid_to = ? WHERE id = ?",
                                (ClaimStatus.SUPERSEDED.value, eval_res.closed_valid_to, tid),
                            )
                        else:
                            conn.execute(
                                "UPDATE claim_versions SET status = ? WHERE id = ?",
                                (ClaimStatus.SUPERSEDED.value, tid),
                            )
                        rel_type = RelationType.REFINES if outcome == InternalOutcome.REFINE else RelationType.REPLACED_BY
                        conn.execute(
                            """INSERT INTO relations (id, source_claim_id, target_claim_id, relation_type, decision_id, reason, evidence_quote, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                            (_new_id("rel"), tid, committed_claim.id, rel_type.value, dec_id, eval_res.explanation, norm.evidence_span, recorded_at),
                        )
                        ev_type = (
                            EventType.CLAIM_REFINED if outcome == InternalOutcome.REFINE
                            else (EventType.CLAIM_CORRECTED if outcome == InternalOutcome.CORRECT else EventType.CLAIM_REPLACED)
                        )
                        key_name = (
                            "refined_claim_id" if outcome == InternalOutcome.REFINE
                            else ("corrected_claim_id" if outcome == InternalOutcome.CORRECT else "replaced_claim_id")
                        )
                        self._append_event_conn(
                            conn,
                            ev_type,
                            [tid, committed_claim.id],
                            recorded_at,
                            actor,
                            policy_id,
                            dec_id,
                            {key_name: tid, "new_claim_id": committed_claim.id, "closed_valid_to": eval_res.closed_valid_to},
                        )

                elif outcome == InternalOutcome.CONFLICT and eval_res.target_claim_ids:
                    for tid in eval_res.target_claim_ids:
                        conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.DISPUTED.value, tid))
                        conn.execute(
                            """INSERT INTO relations (id, source_claim_id, target_claim_id, relation_type, decision_id, reason, evidence_quote, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                            (_new_id("rel"), tid, committed_claim.id, RelationType.CONFLICTS_WITH.value, dec_id, eval_res.explanation, norm.evidence_span, recorded_at),
                        )
                    self._append_event_conn(
                        conn,
                        EventType.CONFLICT_RECORDED,
                        [*eval_res.target_claim_ids, committed_claim.id],
                        recorded_at,
                        actor,
                        policy_id,
                        dec_id,
                        {"competing_claims": [*eval_res.target_claim_ids, committed_claim.id]},
                    )

                elif outcome == InternalOutcome.QUARANTINE and eval_res.target_claim_ids:
                    for tid in eval_res.target_claim_ids:
                        conn.execute(
                            """INSERT INTO relations (id, source_claim_id, target_claim_id, relation_type, decision_id, reason, evidence_quote, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                            (_new_id("rel"), tid, committed_claim.id, RelationType.QUARANTINED_BY.value, dec_id, eval_res.explanation, norm.evidence_span, recorded_at),
                        )

                elif outcome == InternalOutcome.COEXIST and eval_res.target_claim_ids:
                    for tid in eval_res.target_claim_ids[:2]:
                        conn.execute(
                            """INSERT INTO relations (id, source_claim_id, target_claim_id, relation_type, decision_id, reason, evidence_quote, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                            (_new_id("rel"), tid, committed_claim.id, RelationType.COEXISTS_WITH.value, dec_id, eval_res.explanation, norm.evidence_span, recorded_at),
                        )

                # Flag affected dependents
                for dep_id in eval_res.affected_dependencies:
                    conn.execute("UPDATE claim_versions SET status = ? WHERE id = ? AND status = ?", (ClaimStatus.WARNING.value, dep_id, ClaimStatus.CURRENT.value))
                    conn.execute("UPDATE dependency_links SET flagged = 1 WHERE dependent_claim_id = ?", (dep_id,))
                    self._append_event_conn(
                        conn,
                        EventType.DEPENDENCY_FLAGGED,
                        [dep_id],
                        recorded_at,
                        actor,
                        policy_id,
                        dec_id,
                        {"dependent_claim_id": dep_id, "trigger_claim_id": committed_claim.id},
                    )

            # Persist Decision Record
            rec = self._evaluation_to_decision_record(dec_id, obs.id, eval_res, policy_id, recorded_at)
            conn.execute(
                """INSERT INTO decision_records
                   (id, observation_id, incoming_claim_json, candidates_json, comparison_json, rules_fired_json,
                    temporal_analysis_json, context_analysis_json, confidence_json, internal_outcome, official_category,
                    explanation, state_diff_json, affected_dependencies_json, policy_id, created_at, stages_json)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    rec.id,
                    rec.observation_id,
                    json.dumps(rec.incoming_claim.model_dump()),
                    json.dumps([c.model_dump() for c in rec.candidates]),
                    json.dumps([c.model_dump() for c in rec.comparison]),
                    json.dumps([r.model_dump() for r in rec.rules_fired]),
                    json.dumps(rec.temporal_analysis),
                    json.dumps(rec.context_analysis),
                    json.dumps(rec.confidence.model_dump()),
                    rec.internal_outcome.value,
                    rec.official_category.value,
                    rec.explanation,
                    json.dumps([s.model_dump() for s in rec.state_diff]),
                    json.dumps(rec.affected_dependencies),
                    rec.policy_id,
                    rec.created_at,
                    json.dumps(rec.stages),
                ),
            )

            # Persist Review Ledger Items
            for req in eval_res.review_requests:
                affected = list(req.get("affected_claim_ids") or [])
                if committed_claim and committed_claim.id not in affected:
                    affected.append(committed_claim.id)
                rev_id = _new_id("rev")
                rev = ReviewItem(
                    id=rev_id,
                    item_type=ReviewItemType(req["item_type"]),
                    reason=req["reason"],
                    question=req.get("question"),
                    affected_claim_ids=affected,
                    decision_id=dec_id,
                    status=ReviewStatus.OPEN,
                    urgency=req.get("urgency", "medium"),
                    created_at=recorded_at,
                )
                conn.execute(
                    """INSERT INTO review_ledger
                       (id, item_type, reason, question, affected_claim_ids_json, decision_id, status, resolution_json, urgency, created_at, resolved_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)""",
                    (
                        rev.id,
                        rev.item_type.value,
                        rev.reason,
                        rev.question,
                        json.dumps(rev.affected_claim_ids),
                        rev.decision_id,
                        rev.status.value,
                        rev.urgency,
                        rev.created_at,
                    ),
                )
                self._append_event_conn(
                    conn,
                    EventType.REVIEW_CREATED,
                    rev.affected_claim_ids,
                    recorded_at,
                    actor,
                    policy_id,
                    dec_id,
                    {"review_id": rev.id, "item_type": rev.item_type.value},
                )
                created_reviews.append(rev)

        return committed_claim, created_reviews

    def resolve_review_item(self, review_id: str, req: ReviewResolveRequest) -> ReviewItem:
        now_ts = _now_iso()
        with self.db.session() as conn:
            row = conn.execute("SELECT * FROM review_ledger WHERE id = ?", (review_id,)).fetchone()
            if not row:
                raise ValueError(f"Review item '{review_id}' not found.")
            affected_ids: list[str] = json_loads(row["affected_claim_ids_json"], [])
            status_updates: dict[str, str] = {}
            valid_to_updates: dict[str, Optional[str]] = {}

            if req.action == "replace" and len(affected_ids) >= 2:
                winner = req.winning_claim_id or affected_ids[-1]
                for cid in affected_ids:
                    if cid == winner:
                        status_updates[cid] = ClaimStatus.CURRENT.value
                        conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.CURRENT.value, cid))
                    else:
                        status_updates[cid] = ClaimStatus.SUPERSEDED.value
                        w_row = conn.execute("SELECT valid_from FROM claim_versions WHERE id = ?", (winner,)).fetchone()
                        closed = prev_day_iso(w_row["valid_from"]) if w_row and w_row["valid_from"] else now_ts[:10]
                        valid_to_updates[cid] = closed
                        conn.execute("UPDATE claim_versions SET status = ?, valid_to = ? WHERE id = ?", (ClaimStatus.SUPERSEDED.value, closed, cid))

            elif req.action == "modify" and affected_ids:
                base_row = conn.execute("SELECT * FROM claim_versions WHERE id = ?", (affected_ids[-1],)).fetchone()
                if base_row:
                    merged_val = (req.merged_value or "").strip() or base_row["value"]
                    merged_id = _new_id("M")
                    next_ver = max(
                        (conn.execute("SELECT MAX(version) FROM claim_versions WHERE claim_group_id = ?", (base_row["claim_group_id"],)).fetchone()[0] or 1) + 1,
                        2,
                    )
                    conn.execute(
                        """INSERT INTO claim_versions
                           (id, claim_group_id, version, entity_id, entity_name, attribute, value, polarity, context,
                            valid_from, valid_to, date_precision, valid_time_uncertain, observation_id, evidence_span,
                            evidence_start, evidence_end, source_id, status, confidence_label, confidence_score,
                            confidence_components_json, recorded_at, is_demo)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            merged_id,
                            base_row["claim_group_id"],
                            next_ver,
                            base_row["entity_id"],
                            base_row["entity_name"],
                            base_row["attribute"],
                            merged_val,
                            base_row["polarity"],
                            base_row["context"],
                            base_row["valid_from"],
                            None,
                            base_row["date_precision"],
                            base_row["valid_time_uncertain"],
                            base_row["observation_id"],
                            req.note or base_row["evidence_span"],
                            -1,
                            -1,
                            base_row["source_id"],
                            ClaimStatus.CURRENT.value,
                            ConfidenceLevel.HIGH.value,
                            0.9,
                            base_row["confidence_components_json"],
                            now_ts,
                            base_row["is_demo"],
                        ),
                    )
                    status_updates[merged_id] = ClaimStatus.CURRENT.value
                    for cid in affected_ids:
                        status_updates[cid] = ClaimStatus.SUPERSEDED.value
                        conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.SUPERSEDED.value, cid))
                        conn.execute(
                            """INSERT INTO relations (id, source_claim_id, target_claim_id, relation_type, decision_id, reason, evidence_quote, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                            (_new_id("rel"), cid, merged_id, RelationType.REFINES.value, row["decision_id"] or review_id, req.note or f"Merged resolution: {merged_val}", req.note or merged_val, now_ts),
                        )

            elif req.action == "coexist":
                for cid in affected_ids:
                    status_updates[cid] = ClaimStatus.CURRENT.value
                    if req.new_context and cid == affected_ids[-1]:
                        conn.execute("UPDATE claim_versions SET status = ?, context = ? WHERE id = ?", (ClaimStatus.CURRENT.value, req.new_context, cid))
                    else:
                        conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.CURRENT.value, cid))

            elif req.action == "reject":
                loser = affected_ids[-1] if affected_ids else None
                for cid in affected_ids:
                    if cid == loser:
                        status_updates[cid] = ClaimStatus.QUARANTINED.value
                        conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.QUARANTINED.value, cid))
                    else:
                        status_updates[cid] = ClaimStatus.CURRENT.value
                        conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.CURRENT.value, cid))

            elif req.action == "confirm_dependent" and affected_ids:
                dep_id = affected_ids[0]
                status_updates[dep_id] = ClaimStatus.CURRENT.value
                conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.CURRENT.value, dep_id))
                conn.execute("UPDATE dependency_links SET flagged = 0 WHERE dependent_claim_id = ?", (dep_id,))

            elif req.action == "register_attribute":
                inferred_attr = None
                if affected_ids:
                    c_row = conn.execute("SELECT attribute FROM claim_versions WHERE id = ?", (affected_ids[0],)).fetchone()
                    if c_row:
                        inferred_attr = c_row["attribute"]
                attr_name = normalize_attribute_name(req.new_context or inferred_attr or "custom_attribute")
                conn.execute(
                    "INSERT OR IGNORE INTO attribute_specs (name, cardinality, kind, description) VALUES (?, 'single', 'state', ?)",
                    (attr_name, req.note or "User-registered attribute"),
                )
                for cid in affected_ids:
                    status_updates[cid] = ClaimStatus.CURRENT.value
                    conn.execute("UPDATE claim_versions SET status = ? WHERE id = ?", (ClaimStatus.CURRENT.value, cid))

            elif req.action == "answer_question":
                # Store clarification answer cleanly in resolution payload
                pass

            resolution_payload = {
                "action": req.action,
                "winning_claim_id": req.winning_claim_id,
                "new_context": req.new_context,
                "answer_text": req.answer_text,
                "note": req.note,
                "actor": req.actor,
            }
            new_rev_status = ReviewStatus.DISMISSED.value if req.action == "dismiss" else ReviewStatus.RESOLVED.value
            conn.execute(
                "UPDATE review_ledger SET status = ?, resolution_json = ?, resolved_at = ? WHERE id = ?",
                (new_rev_status, json.dumps(resolution_payload), now_ts, review_id),
            )
            self._append_event_conn(
                conn,
                EventType.REVIEW_RESOLVED,
                affected_ids,
                now_ts,
                req.actor,
                "human-review",
                row["decision_id"],
                {
                    "review_id": review_id,
                    "resolution": resolution_payload,
                    "status_updates": status_updates,
                    "valid_to_updates": valid_to_updates,
                },
            )
            updated = conn.execute("SELECT * FROM review_ledger WHERE id = ?", (review_id,)).fetchone()
        return ReviewItem(
            id=updated["id"],
            item_type=ReviewItemType(updated["item_type"]),
            reason=updated["reason"],
            question=updated["question"],
            affected_claim_ids=json_loads(updated["affected_claim_ids_json"], []),
            decision_id=updated["decision_id"],
            status=ReviewStatus(updated["status"]),
            resolution=json_loads(updated["resolution_json"], None),
            urgency=updated["urgency"],
            created_at=updated["created_at"],
            resolved_at=updated["resolved_at"],
        )

    def _append_event_conn(
        self,
        conn: Any,
        event_type: EventType,
        affected_claim_ids: list[str],
        recorded_at: str,
        actor: str,
        policy_id: str,
        decision_id: Optional[str] = None,
        payload: Optional[dict[str, Any]] = None,
    ) -> None:
        conn.execute(
            """INSERT INTO events (id, event_type, affected_claim_ids_json, recorded_at, actor, policy_id, decision_id, payload_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                _new_id("ev"),
                event_type.value,
                json.dumps(affected_claim_ids),
                recorded_at,
                actor,
                policy_id,
                decision_id,
                json.dumps(payload or {}),
            ),
        )
