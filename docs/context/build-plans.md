# Build Plans — Sequential Milestones for VS Code Cline
> Each milestone is self-contained, TDD-first, bounded in file count (ideal for 30B–120B coder models), and ends with a concrete verification command.

- **Milestone 1 — Monorepo Scaffold, Shared Contracts, Infra & Mock Provider**
  - Create pnpm workspace, `tsconfig.base.json`, `.env.example`, `.gitignore`, `config/providers.json`, `infra/caddy/Caddyfile`, `infra/migrations/001_init.sql`, `docker-compose.yml` (8 core services + `mock-provider` under `profiles: [test]`), `packages/contracts` (Zod schemas, `micro_inr` math, JSON schema export), and `services/mock-provider` (deterministic SSE, tool calls, token counts, fault injection, upstream capture endpoint for PII/chaos verification).
  - Verify: `pnpm install && pnpm --filter @tomato/contracts test && pnpm --filter @tomato/mock-provider test && docker compose config`.

- **Milestone 2 — Gateway Core Data Plane (M1 + M2: Auth, SSE, Tools, Routing, Fallback, Circuit Breaker, Chaos)**
  - Build `services/gateway`: HMAC-SHA256 API key lookup + timingSafeEqual, `config/providers.json` adapter layer (Groq, Gemini OpenAI-compat, OpenAI, OpenRouter, mock-provider), chunk-safe `\n\n` SSE streaming (`reply.hijack()` + `undici` `.dump()` + client-abort propagation), tool-call pass-through, unknown/`"auto"` policy routing (`cheapest`/`fastest`/`best_quality`), bounded retries/backoff, circuit breaker (`closed`/`open`/`half_open`), request-scoped `X-Tomato-Chaos: fail-provider=<name>` excluded from global breaker.
  - Verify: `pnpm --filter @tomato/gateway test` (incl. 3-byte split SSE test, tool-call stream test, chaos header failover + breaker isolation test, `"auto"` routing test).

- **Milestone 3 — Budgets, Rate Limits & Async Trace Pipeline (M3 + M7 backend)**
  - Add Redis Lua atomic RPM + `request_id`-keyed TTL `micro_inr` reservation lease + idempotent `settle` Lua + write-through ledger sync; `XADD tomato:traces MAXLEN ~ 50000`; build `services/worker` trace consumer (`XREADGROUP` + `XAUTOCLAIM` + DLQ + Postgres batched `ON CONFLICT (event_id) DO NOTHING`).
  - Verify: `pnpm --filter @tomato/gateway test && pnpm --filter @tomato/worker test` (incl. 20-way parallel tight-budget burst test, stream abort settle test, DLQ poison-event test).

- **Milestone 4 — Guardrails & Semantic Cache (M4 + M5)**
  - Add fail-closed Unicode/separator-normalized PII redactor (Indian phone, email, Verhoeff Aadhaar, PAN) across inbound messages, tool-call args, logs, traces, and 32-char SSE egress window; blocked-topics filter; `ajv` JSON-schema validation with 1 metered repair retry (buffered cleanly when `stream: true`); fail-open HTTP-embedder `pgvector` semantic cache strictly scoped by `(team_id, model_scope, prompt_version, schema_hash, tool_sig)` with synthetic SSE hit replay & hit-rate metric.
  - Verify: `pnpm --filter @tomato/gateway test` (mock-provider captures ZERO raw PII, Verhoeff accepts valid Aadhaar & ignores random 12-digit order ID, Team B misses Team A cache, JSON repair retry fixes malformed JSON once & meters cost).

- **Milestone 5 — Control Plane, Eval Hooks, Prompt Registry, Eval Runner & Shadow Traffic (M6 + G3)**
  - Build `services/control-plane`: `/api/eval/team`, `/api/eval/providers` (env-gated + prod startup guard), CRUD for teams, SHA/HMAC keys (one-time reveal), budgets, routing policies, guardrails, versioned prompts (`{{var}}` interpolation), eval datasets/runs, traces & metrics (`p50/p95`, error rate, cache hit rate, spend by team), shadow comparison stats. Extend `services/worker` with `eval-runner` (v1 vs v2 × 2 models via gateway with `X-Tomato-Cache: bypass`, accuracy/latency/₹ cost, zero-deploy Promote + pub/sub + 15s poll invalidation). Wire bounded drop-on-full shadow traffic tee in `services/gateway`.
  - Verify: `pnpm --filter @tomato/control-plane test && pnpm --filter @tomato/worker test` + smoke check against Caddy `:8000`.

- **Milestone 6 — LangGraph Refund-Resolution Agent (M8)**
  - Build `services/refund-agent` (Python 3.13 + FastAPI + LangGraph): parent `supervisor_graph` + 3 modular subgraphs (`intake_subgraph`, `order_policy_subgraph`, `resolution_subgraph`) with bounded loops + `recursion_limit=20`, seeded mock `orders` table in Postgres, `X-Tomato-Trace-Parent` correlation, zero provider SDK imports (verified by AST/grep test!). Export JSON Schema compatibility check against `packages/contracts`.
  - Verify: `pytest services/refund-agent/tests` (happy refund, >₹2,000 escalation, persistent malformed-JSON bounded termination, zero provider SDK import test).

- **Milestone 7 — Admin UI (G1), 50-Stream Load Test (G2), Full Smoke Test & Docs**
  - Build `apps/admin-ui` (Next.js standalone, NO `/api/*` routes) using `ui-tokens.md`, `ui-rules.md`, and `ui-registry.md` across all 7 routes (`/`, `/traces`, `/teams`, `/prompts`, `/shadow`, `/guardrails`, `/agent`). Run `/hallmark-audit` + `/imprint`.
  - Create `scripts/smoke.mjs` (full M1–M8 + G3 live contract verification against `http://localhost:8000`) and `scripts/loadtest/sse-overhead.mjs` (50 concurrent SSE streams, subtracting provider delay, proving p95 overhead `< 50ms`). Record REAL numbers in `README.md`.
  - Final step: Return to Antigravity for `/bughunter` + `/ponytail-audit` + polish before public GitHub push.
