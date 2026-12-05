# DOMAIN EXPANSION

> **A memory system that evolves without losing its history.**
>
> *Conflict-aware · Context-aware · Time-aware AI memory*

Built for **SpectoV National Hackathon SNH'26 (AI Track — SNH-AI-03: MemoryMesh)**.

---

## Purpose & Problem Being Solved

Standard chatbots, note apps, and basic vector databases treat long-term memory as flat text chunks or blindly overwrite older facts when a newer message arrives. Real-world knowledge evolves across contexts, time intervals, corrections, and conflicting sources.

**DOMAIN EXPANSION** separates natural-language understanding from deterministic memory governance. When a new statement arrives, the system extracts structured claim proposals with verbatim evidence spans, discovers candidate memories, compares context/cardinality/time/authority, and runs a **pure deterministic decision engine** to decide whether to **Coexist**, **Replace**, **Modify**, **Reject (Quarantine)**, or **Flag for Review**—while preserving every historical version in an append-only event log.

---

## Key Features

- **Pure Deterministic Decision Engine**: Ordered 10-rule arbitration (`R-GROUND-01` → `R-CONF-01`) with zero LLM calls, zero system-clock reads, and zero hidden mutable state.
- **Bitemporal Memory (Two Clocks)**: Preserves **Valid Time** (when a fact was true in the world) independently from **Recorded Time** (when the system learned it), supporting out-of-order arrivals, historical reconstruction, and hindsight inspection.
- **Context-Aware & Provenance-Cited Retrieval**: Structured intent parsing + optional local embeddings (`all-MiniLM-L6-v2`) with grouped answers (`current`, `historical`, `disputed`, `quarantined`) and **"Why not?"** exclusion explanations.
- **Genuine Persisted Memory Graph**: Relational graph traversal (direct/transitive dependencies, revision chains, conflict paths, cycle protection) with 3 semantic zoom levels (**Mesh → Cluster → Memory**) in React Flow 12.x.
- **Smart Uncertainty & Review Center**: Abstains rather than guessing on ambiguous entities, uncertain dates, unknown attributes, conflicting equal-tier claims, or semantic implication warnings (e.g., `"You stopped drinking coffee. Do you still like coffee?"`).
- **Policy Replay & Synthetic Evaluation Lab**: Side-by-side comparison of `balanced-v2`, `recency-first` (newest-wins baseline), `similarity-only`, and `cautious` policies from an empty store, plus live-executed synthetic dev/test benchmarks.
- **Multi-Mode Interactive Memory Explorer**: Explore memory through Mesh, Cluster, Memory, and Galaxy 3D visualizations. The 3D force-directed graph uses Three.js and `3d-force-graph` to visualize claim relationships, entity groupings, and memory states. Interactive graph selection connects claims and relationships to a detailed inspector showing evidence, decision history, fired rules, and state changes.

---

## Architecture

```
Input Observation (immutable)
   │
   ▼
[ LLM / Fallback Extractor ]  ──►  Verbatim Span & Schema Validator  ──►  Human Review / Edit
                                                                                  │
   ┌──────────────────────────────────────────────────────────────────────────────┘
   ▼
Normalization & Temporal Phrase Parser
   │
   ▼
Structured Candidate Discovery  ──►  Pure Deterministic Decision Engine (`evaluate_claim`)
                                            │
        ┌───────────────────────────────────┴───────────────────────────────────┐
        ▼                                                                       ▼
Append-Only Event Log & SQLite (WAL)                                   Review & Ambiguity Ledger
        │
        ▼
Memory Graph (Mesh/Cluster/Memory) · Bitemporal Projector · Context-Aware Retrieval
```

---

## Technology Stack

- **Backend**: Python 3.12 (`py -3.12`), FastAPI, Pydantic v2, SQLite (WAL mode), `httpx`, `numpy`, `pytest`, `hypothesis`.
- **Frontend**: React 18, Vite 6, TypeScript, React Flow 12.x (`@xyflow/react`), `3d-force-graph`, Three.js, `three-spritetext`, `d3-scale`, TanStack Query, `lucide-react`, and Vitest.
- **Note on Rollup on Windows**: `frontend/package.json` uses `"overrides": { "rollup": "npm:@rollup/wasm-node@4.69.3" }` so Vite and Vitest run cleanly in environments where Windows Application Control blocks unsigned native `.node` DLLs.
- **Optional ML**:
  - Groq API (`openai/gpt-oss-20b`) via backend-only `GROQ_API_KEY` with 1 automatic retry and deterministic/manual fallback.
  - `sentence-transformers` (`all-MiniLM-L6-v2`) optional via `ENABLE_EMBEDDINGS=true`; application works fully without it.

---

## Decision Engine Rules

1. `R-GROUND-01` / `R-TRUST-01`: Missing/unmatched verbatim evidence span or `UNTRUSTED` source → **QUARANTINE** (*Reject*).
2. `R-ENT-01` / `R-ATTR-UNK-01` / `R-TIME-UNC-01`: Ambiguous entity, unknown attribute, or uncertain date phrase → **NEEDS_REVIEW**.
3. `R-ATTR-01`: No active claims in `(entity, attribute)` slot → **ADD** (*Coexist*).
4. `R-CTX-01` / `R-TIME-BND-01`: Distinct context or bounded temporary interval → **COEXIST**.
5. `R-DUP-01`: Equivalent value in same context → **CORROBORATE** (*Coexist*).
6. `R-SPEC-01`: Strictly more specific compatible value → **REFINE** (*Modify*).
7. `R-CARD-01`: Multi-value attribute without closing cue → **COEXIST**.
8. `R-CUE-CORR-01` / `R-CUE-CHG-01`: Explicit correction → **CORRECT** (*Replace*); explicit change cue → **SUPERSEDE** (*Replace*), flagging downstream dependents.
9. `R-TIME-OOO-01`: Late-arriving older statement → recorded as historical interval without overwriting newer valid state.
10. `R-AUTH-01` / `R-CONF-01`: Higher source authority resolves tiebreak; equal-tier competing claims with no change cue → **CONFLICT** (both sides preserved for human resolution).

---

## Setup & Running on Windows

### 1. Environment Variables (Optional)

Copy `.env.example` to `.env` if you want to provide a Groq API key (`GROQ_API_KEY`). **No API key is required**—the system runs completely offline with deterministic claim extraction and manual claim editing.

### 2. Backend

```powershell
# From repository root: domain-expansion\
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt

# Run backend tests
.\.venv\Scripts\python.exe -m pytest backend\tests -v

# Start FastAPI server (http://127.0.0.1:8000)
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
```

*(Note: invoke `.\.venv\Scripts\python.exe -m pip ...` instead of `pip.exe` if Windows Application Control restricts `.venv\Scripts\pip.exe`.)*

### 3. Frontend

```powershell
cd frontend
npm install
npm test
npm run build
npm run dev
```

Open **http://localhost:5173** in your browser. Vite proxies `/api/*` directly to `http://127.0.0.1:8000`.

---

## Demo Instructions

1. **Workspace**: View live memory health, `Needs Attention` queue, mini cluster mesh, and recent decisions.
2. **Live Challenge**: Pick any scenario from the **Scenario Shelf** (e.g., *Deadline Conflict (Mon vs Wed)*, *Bounded Temporary Stay (Diwali Week)*, *Explicit Correction*, *Untrusted Forwarded Claim*, or *Coffee Habit Clarification*), click **Evaluate Engine**, watch the 8-stage pipeline & Decision Card, and commit.
3. **Memory Explorer**: Toggle **Mesh / Cluster / Memory** inside the diagram, pan/drag freely, and click any claim card (`Memory` panel) or edge arrow (`Relationship` panel) to inspect verbatim evidence, confidence components, and revision chains.
4. **Timeline / Time Machine**: Scrub **Valid Time** (`2026-11-20`) and **Recorded Time** (`2026-12-01`) independently along non-overlapping swimlanes and the synchronized **Two Clocks** view to see what was true, what the system knew, and what **Hindsight** reveals today.
5. **Review Center**: Resolve open conflicts (e.g., Kestrel budget `₹4.0L` vs `₹5.5L`), dependency warnings (`M-0151`, `M-0163`), and clarification questions with live `WHY IT WAS NOT AUTO-RESOLVED` checklists and impact previews.
6. **Policy Replay & Lab**: Compare `balanced-v2` against `recency-first`, `similarity-only`, and `cautious` baselines on `demo-12` and `deadline-conflict`, jump any step back into **Challenge**, and inspect the **Evaluation Suite** tab.

---

## Disclosures

- **AI Models / Providers**: Optional Groq inference (`openai/gpt-oss-20b`) used strictly for structured claim proposal extraction; never used for memory mutation decisions. Optional `all-MiniLM-L6-v2` embeddings for candidate ranking only (`ENABLE_EMBEDDINGS=false` by default). No models were trained or fine-tuned.
- **Synthetic Data**: All seeded demonstration memories, replay sets (`demo-12`, `deadline-conflict`, `python-migration`), and evaluation split scenarios (`dev`, `test`) are synthetic and explicitly labeled as demonstration/synthetic data in the UI and API responses.
- **Known Limitations**: Deterministic heuristic extraction covers common personal/project patterns when `GROQ_API_KEY` is absent; arbitrary complex prose outside those patterns relies on the manual claim editor or Groq LLM extraction.
