# `/be-ambitious` — Deeper, Not Bigger

## Field
Distributed LLM Gateway, FinOps Control Plane & Privacy-Preserving Agent Infrastructure Engineering.

## 1. What a Top Professional Would Do That Wasn't Asked For
1. **Treat the gateway as a strict protocol proxy + financial ledger, not a CRUD wrapper.** Reserve estimated spend atomically in integer `micro_inr` inside Redis Lua before calling upstream, reconcile exact provider token counts (including streaming final usage chunks and worst-case abort accounting) afterward, and isolate chaos-injected failures from the shared global circuit breaker.
2. **Design explicit streaming-seam contracts before coding.** Define exact behavior when `stream: true` collides with (a) semantic cache hit (synthetic OpenAI SSE replay), (b) `response_format.json_schema` repair retry (buffered validation before emitting valid JSON chunks), and (c) outbound PII echo (bounded rolling-window trace redaction).
3. **Prove privacy and hot-path isolation adversarially.** Assert at the mock-provider wire boundary that raw phone/email/Aadhaar/PAN NEVER leaves the gateway, assert Team B never hits Team A's cached embedding, and benchmark 50 concurrent SSE streams with provider sleep subtracted so gateway overhead p95 (`<50ms`) is measured, not claimed.

## 2. Rawest Source Material
- OpenAI `/v1/chat/completions` HTTP + SSE wire format (including `stream_options.include_usage`, `tools` delta indices, `finish_reason: "tool_calls"`, `data: [DONE]`).
- Exact AccioJob hackathon contract (`X-Tomato-Chaos: fail-provider=<name>`, `POST /api/eval/team`, `GET /api/eval/providers`, unknown `"model": "auto"` routing).
- Indian UIDAI Verhoeff checksum algorithm for 12-digit Aadhaar (preventing false positives on 12-digit order IDs) and PAN regex `[A-Z]{5}[0-9]{4}[A-Z]`.
- Live public pricing pages (USD/INR token rates in `config/providers.json` — editable, clearly stamped with date & FX rate).
- Real community failure modes (LiteLLM inline Postgres bloat, Portkey log-volume pricing, OpenRouter sub-provider congestion).

## 3. Specific Methods & Tools
- `Fastify 5` + `undici 7` keep-alive pools + `reply.hijack()` SSE streaming (zero buffering, abort propagation).
- `Redis 7` Lua atomic check-and-reserve scripts + `Redis Streams` consumer groups (`XREADGROUP` + `XACK` + DLQ) + pub/sub policy/prompt invalidation.
- `PostgreSQL 16` + `pgvector` HNSW index with mandatory `WHERE team_id = $1` tenant scoping.
- `LangGraph` modular **subgraphs** (`intake`, `order_policy`, `resolution`) wired by a thin parent supervisor with bounded loop counters + `recursion_limit`.
- `Vitest` + `pytest` TDD Red-Green-Refactor + `scripts/loadtest/` concurrent SSE overhead harness + `ajv` JSON Schema repair validation.

## 4. External Verification (Pass / Fail)
- **Pass:** Single `docker compose up` serves `:8000`; live contract script passes M1–M8 + chaos fallback (request 1 fails over, request 2 still hits healthy primary) + PII absent from upstream capture + cross-team cache miss + 50-stream load test prints real `p95 < 50ms` overhead + Refund Agent completes tool-calling refund with parent/child trace waterfall visible in UI + zero secrets in git.
- **Fail:** Any hardcoded fake metric, unredacted PII reaching upstream or logs, cross-team cache hit, broken SSE chunk splitting, chaos header tripping global circuit breaker, missing `ENABLE_EVAL_HOOKS` gate, or unrun test suite.

## Rewritten Ambitious Engineering Prompt (Embedded in Every Milestone)
> Build Tomato AI Platform to strict wire-protocol, financial-ledger, and privacy-boundary standards: write failing tests first against live HTTP/SSE handlers and mock-provider captures, isolate Postgres writes off the hot path via Redis Streams + DLQ, enforce integer `micro_inr` atomic budgets and team-scoped pgvector cache, verify zero raw Indian PII (phone, email, Verhoeff Aadhaar, PAN) reaches upstream or logs, and close every milestone only with executed command output proving pass criteria.
