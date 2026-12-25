# LLM Council — Architecture Deliberation (`2026-12-25`)

> **Execution mode:** Honest offline 3-panelist Antigravity Goldfish fallback (`llm-council` §3) because local `OmniRoute` (`127.0.0.1:20128`) is unreachable inside the sandbox. Three independent zero-context subagents critiqued the draft architecture with zero flattery.

## Stage 1 — Panelist Findings Summary
- **Response A (Distributed Systems & Hot-Path SRE):**
  - `[P0]` JSON-schema repair retry conflicts with `stream: true` (cannot retry after flushing SSE bytes).
  - `[P0]` Redis Lua reconcile leak on crash/timeout/client abort permanently drains `micro_inr` unless keyed with TTL reservation leases + idempotent settle Lua + sweeper.
  - `[P0]` `X-Tomato-Chaos` poisons shared global circuit breakers unless excluded from breaker increments and gated properly.
  - `[P1]` Unbounded shadow traffic tee multiplies cost/RPM and risks OOM — needs drop-on-full semaphore, isolated shadow quota, zero retries, `shadow: true`.
  - `[P1]` Hot-path semantic cache adds 50–300ms+ on misses — needs strict fail-open timeout, post-PII redaction, scoped key `(team_id, model, tools, params, prompt_version)`.
  - `[P1]` Caddy buffers SSE unless `flush_interval -1` and compression disabled for `text/event-stream`; client disconnects must abort upstream.
  - `[P2]` Redis pub/sub drops invalidations on disconnect (add periodic version polling); bound `tomato:traces` (`MAXLEN ~`) + `XAUTOCLAIM` + Postgres `ON CONFLICT DO NOTHING`; give eval-runner cache bypass & isolated budget.
  - `[P3]` Refund-agent fan-out compounds latency/retries without propagated deadline/budget.
- **Response B (Security, Privacy & Contract Auditor):**
  - `[P0]` Eval hooks behind Caddy `/api/*` expose arbitrary team/key minting if left open in prod — refuse startup in prod without explicit override, optionally require eval secret, allowlist provider egress (anti-SSRF).
  - `[P0]` Shadow tee can exfiltrate PII or trigger side effects to unapproved candidates — require pre-tee redaction, approved-provider allowlist, zero tool execution from shadow, isolated budget/metrics.
  - `[P0]` PII leaks extend beyond inbound text: tool-call JSON args, LangGraph tool outputs/state, SSE deltas splitting Aadhaar/PAN/phone, Redis Streams payloads, and pgvector embeddings — redact ingress & egress with overlap buffering and Unicode/separator normalization.
  - `[P1]` Budget bypass via stream disconnect before reconcile, parallel bursts, and unbilled JSON repair retries — pre-reserve worst-case `micro_inr` including `max_tokens`, reconcile emitted tokens on abort, meter retries.
  - `[P1]` Semantic cache poisoning across users/models/prompt/policy/schema/temp>0 — hash full contract + bypass non-deterministic calls + embed redacted text only.
  - `[P2]` Blocked-topics evasion (Unicode/separator/Hinglish); use `HMAC-SHA256` with server pepper + `timingSafeEqual` + `kid` prefix; Caddy strips spoofable `X-Team-Id`/`XFF` and enforces body caps.
  - `[P3]` Ephemeral Redis resets RPM/spend — write-through spend ledger to Postgres.
- **Response C (Pragmatic Staff Architect for 30B–120B Coder Models):**
  - `[P0]` 10 containers risk 16GB Windows WSL2 OOM — consolidate background loops cleanly and move `mock-provider` to Compose `profiles: [test]`.
  - `[P0]` Missing `packages/contracts` guarantees TS/Python drift on Redis Stream payloads, `micro_inr`, error envelopes, `providers.json`.
  - `[P1]` Unpinned pgvector dims & in-process ONNX embeddings bloat RAM and break `<50ms` p95 — pin one `EMBEDDING_DIM`, fail fast on mismatch, HTTP embeddings only, skip HNSW below 10k rows.
  - `[P1]` High weak-model breakage seams: `reply.hijack()` + SSE framing + `undici` `.dump()`, Lua integer/float math, LangGraph `TypedDict` drops, Next.js `/api/*` colliding with Caddy `/api/*`.
  - `[P2]` Host runs Node `v26`; pin Docker image `node:22-alpine` + `zod@3` + Next.js `output: "standalone"` + explicit Compose `mem_limit`.

## Stage 2 — Anonymized Peer Ranking
1. **#1 (tie) — SRE Panelist & Security Panelist:** Found the highest-severity correctness and privacy bugs (SSE vs JSON repair, Lua lease leaks, multi-surface PII leaks, shadow exfiltration, eval-hook prod exposure, Caddy SSE buffering).
2. **#2 — Pragmatist Panelist:** Caught critical Windows 16GB RAM OOM risk, `packages/contracts` drift, `EMBEDDING_DIM` / HTTP-embedder discipline, and Next.js `/api/*` vs Caddy collision.

## Stage 3 — Chairman Verdict & Locked Mitigations (`[🛑 -> ✅ ALL P0/P1 RESOLVED]`)
Every `[P0]`–`[P2]` finding is adopted into `docs/context/architecture.md`, `constitution.md`, `library-docs.md`, and `review.md`:
1. **8-container lean topology (~2.0 GB total `mem_limit`):** `caddy`, `gateway` (TS), `control-plane` (TS), `worker` (TS — clean separate modules `trace-consumer` + `eval-runner`, crash-isolated from API & hot path!), `refund-agent` (Python 3.13 + FastAPI + LangGraph parent + 3 subgraphs), `admin-ui` (Next.js standalone, ZERO `/api/*` route handlers), `postgres:16` (`pgvector`), `redis:7-alpine`. `mock-provider` under `profiles: [test]` (started effortlessly via `docker compose --profile test up` or natively in Vitest!).
2. **Shared `packages/contracts`:** Single Zod + TS schema source for requests, error envelopes, Redis Stream trace events (with `event_id` for `ON CONFLICT DO NOTHING`), `eval-jobs`, `providers.json`, exporting JSON Schema files verified by `refund-agent` Pydantic tests.
3. **Hardened streaming seams:**
   - `stream: true` + `response_format.json_schema` => explicit documented rule: **buffer completion internally to validate & perform up to 1 repair retry**, then emit compliant OpenAI SSE chunks (preserving contract without corrupting SSE framing; header `X-Tomato-Json-Repair-Buffered: true`).
   - Semantic cache hit + `stream: true` => replay synthetic valid OpenAI SSE chunks + usage + `[DONE]`.
   - Outbound SSE PII scanner => small sliding overlap window (32 chars) buffering trailing digit/alphanumeric runs across chunk boundaries (only flushing on delimiter or stream end; fast-path bypass if `pii_egress_enabled=false`? NO — redact egress in traces & bounded delta window for teams with PII policy enabled!).
   - Caddy => `flush_interval -1` on `/v1/*`, skip gzip on `text/event-stream`, strip spoofable `X-Team-Id` / `X-Internal-*`, `request_body { max_size 2MB }`.
4. **Atomic Redis Lua Lease Ledger:** `request_id`-keyed TTL reservation lease (`300s`) pre-reserves worst-case `micro_inr` (input estimate + capped `max_tokens`); idempotent `settle` Lua releases lease & commits exact delta (including aborted stream partial tokens + metered JSON repair retry cost); periodic sweeper handles hard crashes; Postgres `spend_ledger` provides durable write-through truth!
5. **Chaos, Shadow & Security:**
   - `X-Tomato-Chaos: fail-provider=<name>` excluded from shared circuit-breaker counters (and gated by `ENABLE_CHAOS_HEADER=true` — enabled in dev/eval/hackathon deployments).
   - Eval hooks `/api/eval/*` gated by `ENABLE_EVAL_HOOKS=true` (refuse prod startup if `NODE_ENV=production` && `ENABLE_EVAL_HOOKS=true` without `ALLOW_PROD_EVAL_HOOKS=true`; optional `X-Eval-Secret` when configured).
   - Shadow traffic: pre-tee PII redacted, approved-provider allowlist, zero tool execution from shadow, drop-on-full semaphore (`maxConcurrent=8`), zero retries, isolated shadow cost/metrics (`is_shadow: true`).
   - API keys: `kid` prefix (`tm_live_<8hex>`) + `HMAC-SHA256(API_KEY_PEPPER, rawKey)` + `crypto.timingSafeEqual`.
   - Semantic cache: HTTP-only embedder (`EMBEDDING_DIM` pinned to `384`, fail-fast startup check, exact cosine scan initially — HNSW optional after >10k rows), keyed on `(team_id, model_scope, prompt_version, schema_hash, tool_sig, redacted_text_hash/embedding)`, bypassed when `temperature > 0.3`, `tools` present, or `X-Tomato-Cache: bypass` (used by eval-runner!).
   - Worker reliability: `MAXLEN ~ 50000`, `XAUTOCLAIM` stale pending recovery, DLQ `tomato:traces:dlq` after 5 attempts, Postgres `ON CONFLICT (event_id) DO NOTHING`, Redis pub/sub invalidation + 15s config version poll fallback.
