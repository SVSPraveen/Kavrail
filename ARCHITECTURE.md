# Kavrail Architecture

Kavrail is an OpenAI-compatible LLM gateway, runtime control plane, and standalone agent proxy built by **SVS Praveen** under [Apache-2.0](LICENSE) (with `COMPAT_PROFILE=tomato` preserving the India AI Open hackathon contract).

Detailed design history and internal service decisions live in [`docs/context/architecture.md`](docs/context/architecture.md) and [`docs/context/review.md`](docs/context/review.md).

## 1. Deployment Topologies

### Local / Docker Compose (single origin `http://localhost:8000`)
```text
Client / SDK / Evaluator / Browser
            │
            ▼
       Caddy (:8000)         strips X-Team-Id / X-Tomato-Internal / X-Kavrail-Internal
  ┌────┬────┴────┬────┐      flush_interval -1 on /v1/* and /api/stream (zero SSE buffering)
  │    │         │    │
  ▼    ▼         ▼    ▼
/v1/* /api/*   /api/  /*
      /api/    agent/
      stream   *
  │    │         │    │
  │    │         │    └─► admin-ui (:3000, Next.js 15)
  │    │         └──────► refund-agent (:8082, Python 3.13 + FastAPI + LangGraph)
  │    └────────────────► control-plane (:8081, Fastify 5)
  └─────────────────────► gateway (:8080, Fastify 5 + undici 7)
                             │
             ┌───────────────┴───────────────┐
             ▼                               ▼
     Redis 7 (Lua leases,            Postgres 16 + pgvector
     Streams, Pub/Sub)               (via async worker only)
```

### Zero-Cost Cloud Deploy (`https://kavrail.vercel.app` + `https://kavrail.onrender.com`)
- **Vercel Hobby (`apps/admin-ui`):** Hosts the Next.js 15 dashboard and rewrites `/api/*`, `/v1/*`, `/healthz`, and `/metrics` to Render via `KAVRAIL_BACKEND_URL`.
- **Render Free (`services/all-in-one`):** Runs `gateway`, `control-plane`, and the embedded `TraceConsumer` + `EvalJobConsumer` loops inside one Node 22 process (`--max-old-space-size=384`) behind a lightweight `node:http` edge proxy with zero SSE buffering.
- **Neon Free (`pgvector`, Singapore):** Durable Postgres store. `AUTO_MIGRATE=true` runs `infra/migrations/001_init.sql` idempotently on startup.
- **Redis Cloud Free (30 MB):** 4 TCP connections total (`cmd`, shared `sub`, trace stream reader, eval stream reader), well within the 30-connection / 100 ops/sec free-tier caps.
- **Note:** Python `refund-agent` is omitted on the 512 MB single-service Render Free host (`/api/agent/*` returns a clean `503`); attach it via `REFUND_AGENT_URL` or run `docker compose --profile test up -d --build`.

## 2. Core Data Model (`infra/migrations/001_init.sql`)
All currency values use integer **`micro_inr`** (`1 INR = 1_000_000 micro_inr`) with `BigInt` rounding (`ceil`) to eliminate floating-point drift.

| Table | Purpose | Key Constraints / Indexes |
| --- | --- | --- |
| `teams` | Per-team routing policy, INR/token budgets, RPM, blocked topics, PII mode, shadow config | `CHECK (route_policy IN ('cheapest','fastest','best_quality'))`, `token_budget NULL` = unlimited, `0` = strictly blocked |
| `api_keys` | HMAC-SHA256 hashed keys (`tm_live_<kid>_<secret>`) | `kid PK`, optional per-key `rpm_limit`, `revoked_at` |
| `spend_ledger` | Idempotent per-request spend + token ledger | `request_id PK`, prevents double-counting on replay |
| `semantic_cache` | Tenant-scoped 384-dim `pgvector` cache (Gemini `gemini-embedding-001`, L2-normalized) | B-tree `(team_id, cache_scope_hash, expires_at)`; exact cosine scan (no HNSW overhead under 10k rows) |
| `prompts` / `prompt_versions` | Versioned templates with `{{variables}}` and zero-deploy promote | Partial unique index `WHERE is_live = TRUE` |
| `eval_datasets` / `eval_runs` / `eval_results` | Prompt v1 vs v2 evaluation across models | `team_id` scoped to prevent cross-tenant IDOR |
| `traces` | Async request telemetry (`event_id`, `parent_trace_id`, provider, tokens, cost, latency, overhead, fallback chain, `pii_redacted_count`, `chaos_injected`, `is_shadow`) | `(team_id, created_at DESC)`, `(trace_id)` |
| `orders` | Seeded food-delivery mock DB for `refund-agent` (`ORD-1001`..`ORD-1006`) | Masked phones only; `refund_ref UNIQUE` for idempotency |

## 3. Request Lifecycle (`POST /v1/chat/completions`)
1. Authenticate `Authorization: Bearer tm_live_<kid>_<secret>` using `HMAC-SHA256` + `timingSafeEqual` (bounded 4,096-entry cache invalidated via Redis pub/sub).
2. Validate payload with Zod (`@tomato/contracts`). Check `blocked_topics` across all message roles/names/tool calls (`403` pre-cache).
3. Redact PII and secrets (`NFKC` + format-char stripping, Verhoeff Aadhaar, PAN, phone, email, Luhn card, API keys, DB URLs) **before** embedding, upstream calls, shadow tee, or traces.
4. Check semantic cache (post-redaction, skipped for `tools`, `temperature > 0.3`, `json_schema`, `pii_mode: off`, or active chaos header). External embedding HTTP time is excluded from `gateway_overhead_ms`.
5. Reserve worst-case `micro_inr`, tokens, and sliding-window RPM atomically in one Redis Lua script (`lease:<request_id>`, 300 s TTL).
6. Route `"model": "auto"` (or unknown models) by team policy across `nvidia` (`nemotron-3.5-super-vl-120b-a12b` #1, `nemotron-3.5-lightning-30b-a3b` fallback), `gemini` (`gemini-3.5-flash-lite`), `groq` (`openai/gpt-oss-120b`), and `openrouter` (`openrouter/auto`). Per-request `X-Tomato-Chaos` skips the provider **without** tripping its shared circuit breaker.
7. Settle exact provider token cost idempotently once (including `stream: true` final usage frame and aborts) and fire-and-forget `XADD tomato:traces` to Redis Streams.

## 4. Key Trade-Offs & Decisions
- **TypeScript gateway vs Rust/Go:** Localhost mock SSE overhead measured **`0.07 ms` p95** (`50/50` concurrent streams), orders of magnitude below live multi-provider LLM latency (`370–3970 ms`). Keeping TypeScript let one shared Zod contract (`@tomato/contracts`) govern gateway, control plane, worker, and UI. Extract Rust/Go only if CPU-bound past ~5,000 concurrent streams.
- **Single-process cloud host vs multi-container cloud:** Render Free gives 1 free web service (512 MB RAM, 0.1 CPU) with no separate worker. Combining `gateway`, `control-plane`, and the async worker loops inside `services/all-in-one` keeps Redis connections at `4/30` and RAM under the 384 MB heap cap, at the cost of a 15-minute idle sleep (~30–60 s wake-up) and keeping the Python `refund-agent` separate.
- **Exact `pgvector` scan vs HNSW:** Avoids HNSW index RAM and build cost at hackathon/early-team scale (<10k cached rows per team).
- **Buffered JSON-schema repair on `stream: true`:** Cannot un-send flushed SSE chunks; buffering internally before validating and running at most 1 metered repair retry prevents corrupt concatenated JSON mid-stream.
- **Known limits before real production traffic:** Add auth/session UI for `ADMIN_API_TOKEN` (public demo currently uses `ALLOW_UNAUTH_ADMIN=true` with zero real customer data), enable Redis `--requirepass`, pool `PgOrderRepository` connections, and scope eval worker jobs per team.
