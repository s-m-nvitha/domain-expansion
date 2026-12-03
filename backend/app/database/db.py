"""SQLite database management with WAL mode and append-only event storage."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from app.config import settings


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    trust_tier TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS entities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    entity_type TEXT NOT NULL DEFAULT 'concept',
    aliases_json TEXT NOT NULL DEFAULT '[]',
    cluster TEXT NOT NULL DEFAULT 'General',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attribute_specs (
    name TEXT PRIMARY KEY,
    cardinality TEXT NOT NULL DEFAULT 'single',
    kind TEXT NOT NULL DEFAULT 'state',
    change_cues_json TEXT NOT NULL DEFAULT '[]',
    correction_cues_json TEXT NOT NULL DEFAULT '[]',
    closes_attributes_json TEXT NOT NULL DEFAULT '[]',
    freshness_days INTEGER,
    implication_warning TEXT,
    description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS observations (
    id TEXT PRIMARY KEY,
    raw_text TEXT NOT NULL,
    source_id TEXT NOT NULL,
    reported_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    entered_by TEXT NOT NULL DEFAULT 'user',
    context_hint TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(source_id) REFERENCES sources(id)
);

CREATE TABLE IF NOT EXISTS extraction_runs (
    id TEXT PRIMARY KEY,
    observation_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    proposals_json TEXT NOT NULL,
    validation_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(observation_id) REFERENCES observations(id)
);

CREATE TABLE IF NOT EXISTS claim_versions (
    id TEXT PRIMARY KEY,
    claim_group_id TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    entity_id TEXT NOT NULL,
    entity_name TEXT NOT NULL,
    attribute TEXT NOT NULL,
    value TEXT NOT NULL,
    polarity TEXT NOT NULL DEFAULT 'affirmative',
    context TEXT NOT NULL DEFAULT 'default',
    valid_from TEXT,
    valid_to TEXT,
    date_precision TEXT NOT NULL DEFAULT 'day',
    valid_time_uncertain INTEGER NOT NULL DEFAULT 0,
    observation_id TEXT NOT NULL,
    evidence_span TEXT NOT NULL DEFAULT '',
    evidence_start INTEGER NOT NULL DEFAULT -1,
    evidence_end INTEGER NOT NULL DEFAULT -1,
    source_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'current',
    confidence_label TEXT NOT NULL DEFAULT 'MEDIUM',
    confidence_score REAL NOT NULL DEFAULT 0.7,
    confidence_components_json TEXT NOT NULL DEFAULT '[]',
    recorded_at TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(entity_id) REFERENCES entities(id),
    FOREIGN KEY(observation_id) REFERENCES observations(id),
    FOREIGN KEY(source_id) REFERENCES sources(id)
);

CREATE TABLE IF NOT EXISTS relations (
    id TEXT PRIMARY KEY,
    source_claim_id TEXT NOT NULL,
    target_claim_id TEXT NOT NULL,
    relation_type TEXT NOT NULL,
    decision_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    evidence_quote TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dependency_links (
    id TEXT PRIMARY KEY,
    dependent_claim_id TEXT NOT NULL,
    depends_on_claim_id TEXT NOT NULL,
    dependency_reason TEXT NOT NULL,
    flagged INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    affected_claim_ids_json TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    policy_id TEXT NOT NULL,
    decision_id TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS decision_records (
    id TEXT PRIMARY KEY,
    observation_id TEXT NOT NULL,
    incoming_claim_json TEXT NOT NULL,
    candidates_json TEXT NOT NULL,
    comparison_json TEXT NOT NULL,
    rules_fired_json TEXT NOT NULL,
    temporal_analysis_json TEXT NOT NULL,
    context_analysis_json TEXT NOT NULL,
    confidence_json TEXT NOT NULL,
    internal_outcome TEXT NOT NULL,
    official_category TEXT NOT NULL,
    explanation TEXT NOT NULL,
    state_diff_json TEXT NOT NULL,
    affected_dependencies_json TEXT NOT NULL,
    policy_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    stages_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS review_ledger (
    id TEXT PRIMARY KEY,
    item_type TEXT NOT NULL,
    reason TEXT NOT NULL,
    question TEXT,
    affected_claim_ids_json TEXT NOT NULL,
    decision_id TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    resolution_json TEXT,
    urgency TEXT NOT NULL DEFAULT 'medium',
    created_at TEXT NOT NULL,
    resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_claims_entity_attr ON claim_versions(entity_id, attribute);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claim_versions(status);
CREATE INDEX IF NOT EXISTS idx_events_recorded ON events(recorded_at);
CREATE INDEX IF NOT EXISTS idx_relations_src ON relations(source_claim_id);
CREATE INDEX IF NOT EXISTS idx_relations_tgt ON relations(target_claim_id);
CREATE INDEX IF NOT EXISTS idx_review_status ON review_ledger(status);
"""


class Database:
    def __init__(self, db_path: str | None = None) -> None:
        self.db_path = db_path or settings.domain_expansion_db_path
        if self.db_path != ":memory:":
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._memory_conn: sqlite3.Connection | None = None
        self.init_schema()

    def _connect(self) -> sqlite3.Connection:
        if self.db_path == ":memory:":
            if self._memory_conn is None:
                self._memory_conn = sqlite3.connect(":memory:", check_same_thread=False)
                self._memory_conn.row_factory = sqlite3.Row
                self._memory_conn.execute("PRAGMA foreign_keys=ON;")
            return self._memory_conn
        conn = sqlite3.connect(self.db_path, check_same_thread=False, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    @contextmanager
    def session(self) -> Iterator[sqlite3.Connection]:
        conn = self._connect()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            if self.db_path != ":memory:":
                conn.close()

    def init_schema(self) -> None:
        with self.session() as conn:
            conn.executescript(SCHEMA_SQL)

    def clear_all(self) -> None:
        """Reset all tables (used only by explicit demo reset / tests)."""
        tables = [
            "review_ledger",
            "decision_records",
            "events",
            "dependency_links",
            "relations",
            "claim_versions",
            "extraction_runs",
            "observations",
            "attribute_specs",
            "entities",
            "sources",
        ]
        with self.session() as conn:
            for t in tables:
                conn.execute(f"DELETE FROM {t}")

    def wal_mode_enabled(self) -> str:
        with self.session() as conn:
            row = conn.execute("PRAGMA journal_mode;").fetchone()
            return str(row[0]) if row else "unknown"


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return dict(row)


def json_loads(raw: str | None, default: Any) -> Any:
    if not raw:
        return default
    return json.loads(raw)


db = Database()
