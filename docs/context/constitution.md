# Tomato AI Platform Constitution
> Adapted from `spec-kit` constitution template. Supersedes convenience shortcuts. Amendments require explicit rationale in `docs/decisions/`.

## Core Principles

### I. Hot-Path Isolation (NON-NEGOTIABLE)
The data-plane gateway (`services/gateway`) MUST NEVER await Postgres trace inserts, eval execution, shadow-model completions, or UI analytics queries before flushing a response or SSE chunk. Trace events go exclusively through Redis Streams (`XADD`) with a bounded non-blocking enqueue or in-memory drop-oldest backpressure alarm (never crashing the request).

### II. Exact Wire & Eval Contracts
- `POST /v1/chat/completions`, `X-Tomato-Chaos: fail-provider=<name>`, `POST /api/eval/team`, `GET /api/eval/providers`, and unknown model `"auto"` routing MUST preserve exact field names and status codes.
- Contract tests MUST execute against the live HTTP handlers (never just mocked helper functions).

### III. Fail-Closed Privacy & Security (DPDP-Ready)
- PII redaction (phone, email, Aadhaar w/ Verhoeff, PAN) runs **before** upstream provider dispatch AND **before** any log/trace serialization.
- Raw API keys are returned ONCE at creation and stored ONLY as `HMAC-SHA256(API_KEY_PEPPER, raw_key)` with non-secret `kid` prefix (`tm_live_<8hex>_...`) compared via `crypto.timingSafeEqual`. Never log `Authorization` headers or provider API keys.
- Semantic cache queries MUST filter strictly by `team_id` (cross-team cache leakage is a `[P0]` defect).
- SQL uses parameterized queries only. Zero string interpolation into SQL or shell commands.

### IV. Test-First (TDD Iron Law)
Every non-trivial behavior (state machine, Lua budget/RPM script, PII redactor, Verhoeff check, SSE framer, JSON repair loop, LangGraph subgraph transitions, API contract) starts with a failing test watched failing (`RED`), minimal passing implementation (`GREEN`), and clean refactor. Never weaken or delete test assertions to get green.

### V. Multi-Service Simplicity & YAGNI (Karpathy + Ponytail)
- Keep services lean and single-purpose (amended per `docs/decisions/llm-council-architecture.md` for 16 GB Windows Docker headroom): `caddy`, `gateway` (TS), `control-plane` (TS), `worker` (TS: isolated `trace-consumer` + `eval-runner` loops sharing image), `refund-agent` (Python/LangGraph), `admin-ui` (Next.js standalone), `postgres` (pgvector), `redis`, plus `mock-provider` under Compose `profiles: [test]`. Shared TS/JSON schemas live in `packages/contracts`.
- Do NOT introduce Kafka, Qdrant, ClickHouse, Kubernetes manifests, or speculative microservices unless a measured bottleneck proves Postgres+pgvector + Redis Streams insufficient.

### VI. Self-Learning Mistake Prevention
Every bug fix, review catch, or surprising library behavior MUST be logged to `docs/context/review.md` as a structured prevention rule. Agents MUST read `docs/context/review.md` before starting any milestone.

### VII. Verifiable Completion & Anti-Hallucination
- Every milestone closes ONLY when its concrete verification command exits `0` and `docs/context/progress-tracker.md` + `docs/context/memory.md` are updated.
- Never report unrun tests, invented metrics, or fake load-test numbers. Benchmark outputs in `README.md` must come from an executed load-test script committed to `scripts/loadtest/`.

**Version**: 1.0.0 | **Ratified**: 2026-12-25 | **Last Amended**: 2026-12-25
