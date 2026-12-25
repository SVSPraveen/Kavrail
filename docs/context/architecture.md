# Architecture — Tomato AI Platform
> Locked after `founder-board` and `llm-council` (`2026-12-25`). All services share one monorepo and one public entrypoint (`http://localhost:8000`).

## 1. High-Level Topology (8 Always-On Containers · ~2.0 GB Total `mem_limit`)

```
                         ┌──────────────────────────────┐
Client / Eval / Browser  │   Caddy Edge Proxy (:8000)   │  mem: 64m
────────────────────────>│  • /v1/*  -> gateway:8080    │  flush_interval -1 on SSE
                         │  • /api/* -> control:8081    │  strips X-Team-Id / X-Internal-*
                         │  • /*     -> admin-ui:3000   │  max_size 2MB
                         └───┬──────────┬──────────┬────┘
                             │          │          │
              ┌──────────────┘          │          └──────────────┐
              v                         v                         v
   ┌───────────────────┐     ┌─────────────────────┐    ┌──────────────────┐
   │  gateway (:8080)  │     │ control-plane(:8081)│    │  admin-ui(:3000) │
   │  TS/Fastify+undici│     │ TS/Fastify          │    │  Next.js stdaln  │
   │  HOT PATH ONLY    │     │ Teams/Keys/Budgets/ │    │  ZERO /api/*     │
   │  mem: 256m        │     │ Policies/Prompts/   │    │  mem: 384m       │
   └─┬──────┬───────┬──┘     │ Evals/Traces/EvalHk │    └──────────────────┘
     │      │       │        └───┬──────┬──────────┘
     │      │       │            │      │
     │      │   (HTTP only!)     │      │        ┌──────────────────────────┐
     │      │   ┌────────────────┘      │        │  refund-agent (:8082)    │
     │      │   │  LLM Providers        │        │  Py 3.13/FastAPI/        │
     │      │   │  • Groq / Gemini /    │        │  LangGraph: supervisor   │
     │      │   │    OpenAI / OpenRouter│        │   ├─ intake_subgraph     │
     │      │   │  • mock-provider      │        │   ├─ order_policy_subgr  │
     │      │   │    (profile: test)    │        │   └─ resolution_subgraph │
     │      │   │                       │        │  Calls ONLY :8000/v1/*   │
     │      v   v                       v        │  mem: 256m               │
   ┌─────────────────┐          ┌─────────────┐  └────────────┬─────────────┘
   │  redis:7-alpine │<─────────│worker (TS)  │               │ HTTP to :8000
   │  • Lua RPM+₹    │          │• trace-cnsmr│<──────────────┘ (via Caddy)
   │    lease ledger │          │  (XREADGROUP│
   │  • tomato:traces│          │  +XAUTOCLAIM│
   │  • eval-jobs    │          │  +DLQ)      │
   │  • pub/sub inv  │          │• eval-runner│
   │  mem: 128m      │          │  mem: 192m  │
   └─────────────────┘          └──────┬──────┘
                                       │ batched INSERT ON CONFLICT DO NOTHING
                                       v
                            ┌─────────────────────┐
                            │ postgres:16+pgvector│
                            │ Control plane,      │
                            │ spend_ledger,       │
                            │ traces, prompts,    │
                            │ evals, orders(demo),│
                            │ semantic_cache      │
                            │ mem: 512m           │
                            └─────────────────────┘
```

## 2. Exact Monorepo Directory Structure
```text
Acciojobs/
├─ CLAUDE.md, AGENTS.md, .env.example, docker-compose.yml, pnpm-workspace.yaml, package.json, tsconfig.base.json
├─ .clinerules/                     # Rules + 6 workflow docs
├─ config/
│  └─ providers.json                # Provider base URLs, models, INR pricing/1M tokens, allowed_for_shadow
├─ infra/
│  ├─ caddy/Caddyfile               # Single-origin :8000 reverse proxy
│  └─ migrations/                   # Sequential idempotent SQL (001_init.sql ...)
├─ packages/
│  └─ contracts/                    # Shared Zod schemas, TS types, micro_inr helpers, JSON Schema exporter
├─ services/
│  ├─ gateway/                      # Data plane (Fastify 5 + undici 7)
│  ├─ control-plane/                # Control plane API + /api/eval/* hooks (Fastify 5)
│  ├─ worker/                       # Async trace-consumer + eval-runner (separate process, shared TS image)
│  ├─ mock-provider/                # Deterministic OpenAI-compat SSE/tools/fault server (Compose profile: test)
│  └─ refund-agent/                 # Python 3.13 + FastAPI + LangGraph (supervisor + 3 subgraphs)
├─ apps/
│  └─ admin-ui/                     # Next.js App Router (standalone, NO /api/* routes)
├─ scripts/
│  ├─ smoke.mjs                     # End-to-end M1-M8 contract verification against :8000
│  └─ loadtest/                     # 50-concurrent-SSE-stream overhead benchmark (excludes provider time)
├─ docs/                            # context/, decisions/, specs/
└─ founder/                         # Founder Kit artifacts
```

## 3. Data-Plane Request Lifecycle (`POST /v1/chat/completions`)
1. **Ingress & Auth:** Validate payload (`zod`), generate `request_id` & `trace_id`, extract `Authorization: Bearer tm_live_<kid>_<secret>`, lookup cached team/key config (HMAC-SHA256 + `timingSafeEqual`; periodic 15s version poll + Redis pub/sub invalidation). Reject invalid/revoked key with `401`.
2. **Policy & Guardrails (Ingress):** Normalize Unicode/separators. Check `blocked_topics` (fail `403` / `400` clearly). Run `redactPii()` on ALL message content AND tool-call JSON arguments (phone, email, Verhoeff-validated Aadhaar, PAN). **Raw PII never proceeds further.**
3. **Atomic RPM + Lease Budget Reserve (Redis Lua):** Single Lua call checks per-key sliding-window RPM (`429 rate_limit_exceeded` + `Retry-After`) and atomically reserves worst-case `micro_inr` under `lease:<request_id>` (TTL `300s`) against team cap (`429 budget_exceeded`). Write-through ledger protects against Redis restarts.
4. **Prompt Version Resolution (optional):** If `X-Tomato-Prompt` header (or `metadata.prompt_id`) supplied, render live versioned prompt + `{{variables}}` from cached registry.
5. **Semantic Cache Lookup (fail-open, timeout <=120ms):** Skip if `tools` present, `temperature > 0.3`, `response_format` repair retry, or `X-Tomato-Cache: bypass`. Embed **redacted** text via HTTP embedder (`EMBEDDING_DIM` pinned to `384`). Query `semantic_cache` strictly scoped by `(team_id, model_scope, prompt_version, schema_hash, tool_sig, expires_at)`. On hit: emit synthetic SSE (if `stream: true`) or JSON, reconcile `0` upstream token cost, emit trace (`cache_hit: true`).
6. **Routing & Resilience:** Unknown model (incl. `"auto"`) resolves via team policy (`cheapest`, `fastest`, `best_quality`) to ordered healthy providers from `config/providers.json`. For each candidate:
   - If `X-Tomato-Chaos: fail-provider=<name>` matches (and `ENABLE_CHAOS_HEADER=true`), record synthetic attempt (`chaos_injected: true`) and skip **without incrementing the global circuit breaker**.
   - Check circuit breaker (`closed` / `open` / `half_open`).
   - Dispatch via `undici` keep-alive pool with explicit connect/TTFT/total timeouts and client-disconnect `AbortController`.
   - On `429`/`5xx`/timeout: drain/destroy body, bounded jittered retry, record breaker failure, fail over to next provider.
7. **Streaming & JSON-Schema Repair Seams:**
   - Normal `stream: true`: `reply.hijack()`, chunk-safe `\n\n` SSE parser, optional 32-char overlap egress PII redaction window, capture final `usage` chunk, flush `data: [DONE]\n\n`.
   - `response_format.json_schema`: validate via `ajv`; if invalid, issue **at most 1 metered repair retry** appending validation error. When combined with `stream: true`, buffer internally first (`X-Tomato-Json-Repair-Buffered: true`) then emit valid SSE chunks so framing never corrupts.
8. **Idempotent Budget Settle & Async Trace:** Execute `settle` Lua once (guarded by `settled:<request_id>`) releasing lease & applying exact provider-reported token cost (or conservative emitted-token estimate on abort/disconnect). Fire-and-forget `XADD tomato:traces MAXLEN ~ 50000` with **redacted** summary + `event_id` (NEVER blocks response!).
9. **Optional Shadow Traffic Tee (G3):** If policy has `shadow_provider` (allowlisted `allowed_for_shadow: true`) and random sample hits: enqueue to bounded in-memory semaphore (`maxConcurrent=8`, drop-on-full), **pre-redacted**, **no tools executed**, **0 retries**, isolated shadow metrics/budget, trace tagged `is_shadow: true`.

## 4. LangGraph Refund-Resolution Agent (`services/refund-agent`)
- Parent `supervisor_graph` (typed `AgentState`, `recursion_limit=20`) wires **3 focused subgraphs**:
  1. `intake_subgraph` — PII sanity check, intent classification, order ID extraction, bounded clarify loop (`clarify_attempts < 2`).
  2. `order_policy_subgraph` — calls gateway tools against Postgres `orders` table (mock seeded Indian food-delivery orders), checks delivery status/window/value threshold (escalates refunds `> ₹2,000` to human review).
  3. `resolution_subgraph` — idempotent refund/credit DB write (keyed by `order_id`), structured JSON reply validated against schema (`repair_attempts < 1`), parent `trace_id` propagated via `X-Tomato-Trace-Parent`.
- Strictly **ZERO** direct provider SDK imports in `services/refund-agent`.

## 5. Key Env Flags
- `ENABLE_EVAL_HOOKS=true` (mounts `/api/eval/team` and `/api/eval/providers`; **refuses startup** if `NODE_ENV=production` without `ALLOW_PROD_EVAL_HOOKS=true`).
- `ENABLE_CHAOS_HEADER=true` (enables `X-Tomato-Chaos: fail-provider=<name>`).
- `EMBEDDING_DIM=384`, `EMBEDDING_PROVIDER_URL`, `EMBEDDING_API_KEY` (optional — cache gracefully degrades to fail-open miss if unset!).
- `API_KEY_PEPPER` (secret HMAC-SHA256 pepper).
- `TOMATO_GATEWAY_URL=http://caddy:8000` (inside Compose).
