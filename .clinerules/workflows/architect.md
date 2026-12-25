# /architect — Pre-Build Decision & Technical Spec Workflow
> Adapted from the JSM engineering workflow (`/architect`). Run BEFORE coding any new milestone, multi-file subsystem, or architectural change.

## Steps
1. **Read grounding files:** `docs/context/architecture.md`, `docs/context/constitution.md`, `docs/context/review.md`, and `docs/context/library-docs.md`.
2. **Surface hidden assumptions & seams:**
   - What inputs cross a trust or process boundary?
   - What happens on timeout, 429, 5xx, disconnect, malformed JSON, empty stream, or duplicate retry?
   - Does this touch SSE streaming, hot-path latency (<50ms p95), money math (`micro_inr`), PII redaction, or `team_id` isolation?
3. **Choose the simplest viable design (`ponytail` + `karpathy-guidelines`):**
   - Reuse existing helpers, standard library, or installed deps.
   - If building a LangGraph workflow, split into focused **subgraphs** with bounded counters and a thin parent supervisor graph.
4. **Write spec file** at `docs/specs/<slug>.md` with:
   - Exact files to create/modify
   - Request/response schemas & error codes
   - Failure modes & edge cases mapped to tests
   - Concrete verification command (pass/fail criteria)
5. **Gate:** Do NOT write production code until the spec names its failing test cases first.
