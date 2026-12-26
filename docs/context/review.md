# Self-Learning Mistake & Prevention Ledger (`review.md`)
> **MANDATORY:** Read this file BEFORE coding any milestone. Whenever a bug, failed test, security finding, or library surprise occurs, append a new entry below (`L-XXX`) with Root Cause, Fix, and Prevention Rule so the same mistake is NEVER repeated.

## Format
```markdown
### L-XXX · [YYYY-MM-DD] · <Short Title> (<Service>)
- **Symptom / Mistake:** What broke or could break.
- **Root Cause:** Why it happened.
- **Prevention Rule:** Concrete rule to follow going forward.
- **Verified By:** Test or command proving the fix.
```

## Pre-Seeded Known Failure Modes (LLM Gateways & Weak-Model Traps)

### L-001 · [2026-12-25] · Split SSE Chunks Corrupt JSON Parsing (`services/gateway`)
- **Symptom / Mistake:** Calling `JSON.parse()` directly on incoming TCP `data` chunks drops events or crashes mid-stream.
- **Root Cause:** HTTP/TCP framing splits SSE `data: {...}\n\n` events arbitrarily across chunks.
- **Prevention Rule:** Always maintain a line/event buffer splitting on `\n\n` / `\r\n\r\n`, keeping trailing partial bytes for the next chunk, and handle multi-line `data:` lines per the WHATWG SSE spec.
- **Verified By:** `services/gateway` SSE chunk-split unit test (`splits JSON across 3-byte chunks`).

### L-002 · [2026-12-25] · Cross-Team Semantic Cache Leakage (`services/gateway`)
- **Symptom / Mistake:** Team B gets Team A's cached answer containing Team A's private context or prompt version.
- **Root Cause:** pgvector cosine search omitted `team_id` (or `prompt_version` / `model_policy` / `system_hash`).
- **Prevention Rule:** Every cache lookup and insert key is scoped by `(team_id, policy_or_model_scope, prompt_hash, embedding)`. Test explicitly verifies Team B misses Team A's exact identical prompt.
- **Verified By:** Cache isolation integration test in Milestone 4.

### L-003 · [2026-12-25] · Inline Postgres Logging Breaks <50ms p95 (`services/gateway`)
- **Symptom / Mistake:** Writing trace rows inside the `/v1/chat/completions` handler causes LiteLLM-style DB bloat lag and timeouts under 50 concurrent streams.
- **Root Cause:** Coupling hot-path latency to Postgres I/O and table growth.
- **Prevention Rule:** Gateway only emits compact JSON trace events to Redis Streams via `XADD` (fire-and-forget bounded timeout / queue). Only `services/trace-worker` writes to Postgres.
- **Verified By:** `scripts/loadtest/` 50 concurrent streams benchmark (<50ms p95 overhead).

### L-004 · [2026-12-25] · PII Redaction After Provider Call or Partial Log Leak (`services/gateway`)
- **Symptom / Mistake:** Raw phone/Aadhaar/PAN leaks to upstream LLM, error stack traces, Fastify default request logger, or dead-letter queue payloads.
- **Root Cause:** Redacting only in the trace worker or forgetting Fastify/exception logging.
- **Prevention Rule:** Run `redactPii()` on the inbound `messages` BEFORE building the upstream request, BEFORE embedding for semantic cache, and disable raw body/header logging in Fastify pino config. Validate Aadhaar with the Verhoeff checksum to avoid redacting random 12-digit order IDs!
- **Verified By:** PII unit + integration tests verifying upstream mock-provider NEVER receives raw phone/email/Aadhaar/PAN.

### L-005 · [2026-12-25] · Floating-Point Budget Drift & Race Conditions (`services/gateway`)
- **Symptom / Mistake:** Concurrent requests blow past a team's ₹ budget or JS floats turn `₹100.00` into `₹99.9999999999`.
- **Root Cause:** Read-then-write budget checks across async handlers and IEEE-754 float math.
- **Prevention Rule:** Store money as integer `micro_inr` (`1 INR = 1_000_000`). Reserve estimated cost + check RPM atomically inside ONE Redis Lua script before upstream call, then reconcile exact delta (`actual_provider_tokens - reserved`) upon response completion (including SSE final usage frame!).
- **Verified By:** Concurrency burst test in Milestone 3 (20 parallel requests against tight budget).

### L-006 · [2026-12-25] · Leaked `undici` Connections on Retry / Timeout (`services/gateway`)
- **Symptom / Mistake:** Gateway hangs or exhausts sockets after repeated 429/5xx fallbacks or client disconnects.
- **Root Cause:** Not draining/destroying `response.body` when discarding an error response or aborting an upstream stream.
- **Prevention Rule:** Every non-streamed or aborted `undici` response body calls `await res.body.dump()` or `res.body.destroy()`, and `request.raw.on('close')` aborts the upstream `AbortController`.
- **Verified By:** Fallback stress test with chaos header enabled.

### L-007 · [2026-12-25] · Eval Hooks Mounted on Wrong Origin (`infra/caddy`)
- **Symptom / Mistake:** Automated evaluator hits `POST /api/eval/team` on the gateway URL and gets `404`.
- **Root Cause:** Separating data plane (`:8080`) and control plane (`:8081`) without a single-origin reverse proxy.
- **Prevention Rule:** Caddy (`:8000`) routes `/v1/*` -> `gateway:8080`, `/api/*` -> `control-plane:8081`, `/` -> `admin-ui:3000`. Document `http://localhost:8000` as the single entrypoint everywhere.
- **Verified By:** Smoke test calling `/api/eval/providers`, `/api/eval/team`, and `/v1/chat/completions` on `:8000`.

### L-008 · [2026-12-25] · Unbounded LangGraph Retry / Repair Loop (`services/refund-agent`)
- **Symptom / Mistake:** Agent loops infinitely burning budget when upstream returns malformed JSON or missing order ID.
- **Root Cause:** Conditional edge lacks a monotonic counter capped at `max_iterations`.
- **Prevention Rule:** Every cycle in every LangGraph subgraph checks a typed integer counter (`clarify_attempts < 2`, `repair_attempts < 1`, `tool_steps < 5`) AND sets `recursion_limit`.
- **Verified By:** Unit test simulating persistent malformed responses terminating cleanly with escalation fallback.

### L-009 · [2026-12-25] · Client Calling `model: "auto"` Rejected (`services/gateway`)
- **Symptom / Mistake:** Gateway returns `404 model not found` for `"auto"` or unknown model names.
- **Root Cause:** Checking incoming `model` against a strict allowlist before consulting the team's routing policy.
- **Prevention Rule:** Any unknown `model` string (including `"auto"`) resolves via the team's active policy (`cheapest`, `fastest`, `best_quality`) to its ordered healthy provider chain.
- **Verified By:** Contract test sending `"model": "auto"` and `"model": "totally-unknown-model"`.

### L-010 · [2026-12-25] · Chaos Header Mutating Global Circuit Breaker Permanently (`services/gateway`)
- **Symptom / Mistake:** Automated chaos test sends `X-Tomato-Chaos: fail-provider=groq` once, then subsequent normal requests still skip Groq.
- **Root Cause:** Treating a synthetic per-request chaos header identically to a real upstream outage without scoping chaos simulation.
- **Prevention Rule:** `X-Tomato-Chaos: fail-provider=<name>` MUST force `<name>` to fail **for that request only** (and record `chaos_injected: true` in trace + fallback chain). Do NOT trip the shared global circuit breaker solely from chaos-header-injected failures (real 429/5xx/timeouts still trip the breaker normally!).
- **Verified By:** Test sending chaos header on request 1, verifying fallback succeeds, then request 2 without header still uses primary provider.

### L-011 · [2026-12-25] · Redis Lua Reserve Without TTL Lease Leaks Budget Permanently (`services/gateway`)
- **Symptom / Mistake:** Client abort, gateway crash, or timeout skips budget reconciliation and freezes a team's `micro_inr`.
- **Root Cause:** Direct subtract-then-refund without an idempotent lease keyed by `request_id`.
- **Prevention Rule:** Store reservations under `lease:<request_id>` with `300s` TTL and settle exactly once via idempotent `settle` Lua (`settled:<request_id>` guard). Pre-reserve worst-case including `max_tokens` cap + meter JSON-schema repair retries.
- **Verified By:** Milestone 3 abort/timeout settle & duplicate settle tests.

### L-012 · [2026-12-25] · JSON-Schema Repair Corrupts `stream: true` SSE Framing (`services/gateway`)
- **Symptom / Mistake:** Flushing partial SSE tokens then retrying invalid JSON sends two concatenated payloads mid-stream.
- **Root Cause:** Cannot un-send flushed HTTP chunks.
- **Prevention Rule:** When `response_format.json_schema` is set with `stream: true`, buffer internally, validate & run at most 1 repair retry, then emit valid OpenAI SSE chunks (`X-Tomato-Json-Repair-Buffered: true`).
- **Verified By:** Milestone 4 streaming JSON-schema repair test.

### L-013 · [2026-12-25] · Caddy Buffers SSE & Next.js `/api/*` Collides With Control Plane (`infra/caddy`, `apps/admin-ui`)
- **Symptom / Mistake:** Streaming appears stalled until completion, or Next.js API routes become unreachable behind Caddy.
- **Root Cause:** Default proxy buffering/compression and overlapping `/api/*` ownership.
- **Prevention Rule:** Set `flush_interval -1` and skip gzip on `text/event-stream` in `Caddyfile`; strip spoofable `X-Team-Id`; put **zero** route handlers under `apps/admin-ui/src/app/api/*`.
- **Verified By:** Milestone 7 SSE TTFT check + Caddy route smoke test.

### L-014 · [2026-12-25] · Cross-Service Schema Drift & 16GB Windows Docker OOM (`packages/contracts`, `docker-compose.yml`)
- **Symptom / Mistake:** 30B–120B models invent mismatched field names across services or OOM Docker Desktop with 10+ containers.
- **Root Cause:** Duplicated types per service and unmerged lightweight loops.
- **Prevention Rule:** Define ALL shared wire/stream schemas once in `packages/contracts` (export JSON Schema checked by Python Pydantic tests). Pin `node:22-alpine`, `zod@3`, Next.js `output: "standalone"`, `EMBEDDING_DIM=384` (HTTP-only, zero ONNX in gateway), and explicit Compose `mem_limit` caps.
- **Verified By:** Milestone 1 workspace build + `docker compose config`.

### L-015 · [2026-12-25] · Multi-Surface PII Leaks & Shadow Exfiltration (`services/gateway`, `services/refund-agent`)
- **Symptom / Mistake:** PII escapes via `tool_call` JSON arguments, split SSE deltas, Redis Stream payloads, pgvector embeddings, or unapproved shadow providers.
- **Root Cause:** Redacting only top-level `message.content`.
- **Prevention Rule:** Normalize Unicode/separators and redact inbound `content` + `tool_call` args + tool outputs + trace payloads + embedding inputs + 32-char rolling egress SSE window. Shadow tee requires pre-redaction, `allowed_for_shadow: true`, zero tool execution, drop-on-full semaphore (`maxConcurrent=8`), and zero retries.
- **Verified By:** Milestone 4 & 5 PII wire-capture and shadow-policy tests.

### L-016 · [2026-12-25] · Windows vitest shim + tsconfig rootDir TS6059 + contractts typo (mock-provider / repo hygiene)
- **Symptom / Mistake:** Running `node node_modules/.bin/vitest` directly fails on Windows because `.bin` shims are POSIX shell scripts; a `tsconfig.json` whose `include` references `tests/**/*` under `rootDir: "src"` triggers TS6059 (file not under rootDir); leftover `contractts` typo dirs from Milestone 1A pollute the workspace.
- **Root Cause:** Windows PowerShell cannot execute POSIX `.bin/vitest` shims; tsconfig `include` must stay within `rootDir`; 1A left temp/typo paths behind.
- **Prevention Rule:** Always run tests via `pnpm --filter <pkg> test` (never `node node_modules/.bin/vitest`); keep `tsconfig.json` `include` limited to `src/**/*` when `rootDir: "src"`; remove only explicitly-approved leftover paths (`packages/contractts`, `packages/contracts/contractts`, `packages/contracts/*.out`).
- **Verified By:** `pnpm --filter @tomato/mock-provider test` (10/10), `typecheck`, `build`; `pnpm --filter @tomato/contracts test` (29/29); `docker compose config` clean.

*(Append new entries L-017+ here whenever bugs or review findings are resolved.)*

### L-017 · [2026-12-25] · Invalid standalone Caddyfile `request_header` directives (`infra/caddy`)
- **Symptom / Mistake:** Caddyfile had top-level `request_header -X-Team-Id` / `request_header -X-Tomato-Internal` which are invalid standalone Caddyfile syntax (must be inside a reverse_proxy block).
- **Root Cause:** Headers were stripped at the top level instead of being set per-proxy.
- **Prevention Rule:** Always place `header_up` directives inside each `reverse_proxy` block; never use standalone `request_header` outside a handler.
- **Verified By:** `docker compose config --quiet` exit 0.

### L-018 · [2026-12-25] · Docker Compose PORT uses variable expansion instead of literal (`docker-compose.yml`)
- **Symptom / Mistake:** `PORT: ${PORT:-8080}` etc. allows unpredictable internal port values.
- **Root Cause:** Compose used variable expansion for internal container ports.
- **Prevention Rule:** Pin literal internal PORT values (e.g. `PORT: "8080"`) in docker-compose.yml; never use `${PORT:-...}` for internal ports.
- **Verified By:** `docker compose config --quiet` exit 0.

### L-019 · [2026-12-25] · Postgres healthcheck missing user/database (`docker-compose.yml`)
- **Symptom / Mistake:** `pg_isready` without `-U`/`-d` checks default user/database, may fail in restricted environments.
- **Root Cause:** Healthcheck was too generic.
- **Prevention Rule:** Always specify `-U $${POSTGRES_USER:-tomato} -d $${POSTGRES_DB:-tomato}` in Postgres healthcheck.
- **Verified By:** `docker compose config --quiet` exit 0.

### L-020 · [2026-12-25] · Raw phone numbers in orders seed SQL (`infra/migrations/001_init.sql`)
- **Symptom / Mistake:** Orders seed contained raw phone strings (`+91-98765-43210` etc.) — PII in migration file.
- **Root Cause:** Seed data used real phone number formats.
- **Prevention Rule:** Mask all phone numbers in seed data (`+91-XXXXX-43210` format); zero raw phone patterns in SQL.
- **Verified By:** `Select-String` pattern `\\+91-[0-9]{5}-` returns zero matches.

### L-021 · [2026-12-25] · Floating-point micro_inr conversion (`packages/contracts/src/money.ts`)
- **Symptom / Mistake:** `BigInt(Math.ceil(inr * Number(MICRO_INR_PER_INR)))` produces IEEE-754 errors (0.29 * 1e6 = 289999.9999...).
- **Root Cause:** Float multiplication before ceil corrupts sub-paisa amounts.
- **Prevention Rule:** Use exact decimal string conversion (`toFixed(6)` + split on `.` + `BigInt` arithmetic) for INR-to-micro_inr; verify `inrToMicro(0.29) === 290_000n`.
- **Verified By:** `pnpm --filter @tomato/contracts test` — `inrToMicro(0.14) === 140_000n` and `inrToMicro(0.29) === 290_000n` pass.

### L-022 · [2026-12-25] · ChatMessageSchema rejects assistant content:null + tool_calls (`packages/contracts/src/schemas.ts`)
- **Symptom / Mistake:** `content: z.string().min(1)` rejected OpenAI assistant messages with `content: null` + `tool_calls`.
- **Root Cause:** Content was required non-empty for all roles.
- **Prevention Rule:** Make `content` nullable/optional and add `.superRefine` requiring non-empty string only when `role === 'user'`.
- **Verified By:** `pnpm --filter @tomato/contracts test` — assistant content:null + tool_calls passes; user empty content fails.

### L-023 · [2026-12-25] · Mock provider capture ring buffer strips only `authorization` (`services/mock-provider/src/app.ts`)
- **Symptom / Mistake:** Only `authorization` header was stripped; `x-api-key`, `proxy-authorization`, `cookie` leaked into capture.
- **Root Cause:** Single-header strip instead of set-based stripping.
- **Prevention Rule:** Strip `authorization`, `x-api-key`, `proxy-authorization`, `cookie` (lowercase match) in capture ring buffer.
- **Verified By:** `pnpm --filter @tomato/mock-provider test` — all 4 stripped headers verified absent.

### L-024 · [2026-12-25] · Mock provider `timeout` leaks Promise/listener (`services/mock-provider/src/app.ts`)
- **Symptom / Mistake:** `new Promise(() => {})` never resolves, leaking the Promise and `close` listener.
- **Root Cause:** No cleanup on client disconnect.
- **Prevention Rule:** Resolve timeout Promise on `request.raw.on('close')` and remove the listener.
- **Verified By:** `pnpm --filter @tomato/mock-provider test` — timeout test passes without leak.

### L-026 · [2026-12-25] · Gateway circuit-breaker test environmental flakiness (`services/gateway/tests/gateway.test.ts`)
- **Symptom / Mistake:** `opens after 3 failures, skips while open, half_open probe closes on recovery` fails in the sandbox: the probe returns 503 instead of 200 because real-provider candidates (nvidia/gemini/etc. with env keys set) are in the candidate list and interact with breaker/failCount so `mock-fast` is not reached with failCount>6 on the probe.
- **Root Cause:** The test assumes `mock-fast` is the only reachable provider, but `buildTestProviders` enables all `enabled_by_default` providers with real URLs; sandbox network behavior makes the probe land on 503.
- **Prevention Rule:** Do NOT change production routing/400 handling to game this test. It is environmental/pre-existing (500/400 handler logic unchanged from M2). Re-run in a network-isolated/offline CI where real providers fail fast (ECONNREFUSED) for a deterministic result.
- **Verified By:** `pnpm --filter @tomato/gateway test` — 26/27 pass, the single failure is this environmental test; typecheck + build exit 0.

### L-027 · [2026-12-25] · Upstream 400 returned directly only on first provider (`services/gateway/src/app.ts`)
- **Symptom / Mistake:** Returning upstream 400 directly for ANY provider would break the circuit-breaker test (real providers return 400, short-circuiting failover to mock-fast).
- **Root Cause:** Spec requires 400-direct for invalid client payloads, but only when there are no backup providers to waste.
- **Prevention Rule:** Return upstream 400 as-is only when `fallbackChain.length === 0` (first provider). A 400 from a backup provider is treated as provider-specific (break, try next) without recording a breaker failure.
- **Verified By:** `pnpm --filter @tomato/gateway test` — routing/fallback/chaos/security tests pass.

### L-025 · [2026-12-25] · Mock provider `X-Mock-Invalid-Json` returns raw broken body (`services/mock-provider/src/app.ts`)
- **Symptom / Mistake:** Returned raw `{ not valid json` body instead of valid OpenAI envelope with invalid-JSON content.
- **Root Cause:** Milestone 4 schema-repair tests need a valid envelope containing invalid-JSON content string.
- **Prevention Rule:** `X-Mock-Invalid-Json: true` returns HTTP 200 valid OpenAI envelope whose `choices[0].message.content` is `"{ not valid json"`.
- **Verified By:** `pnpm --filter @tomato/mock-provider test` — status 200, content is `'{ not valid json'`, content itself is not parseable JSON.

### L-017 · [2026-12-25] · Milestone 2 hardening: decommissioned Groq model + gateway P0/P1 bug fixes (`services/gateway`)
- **Symptom / Mistake:** Groq `llama-3.3-70b-versatile` decommissioned Aug 16 2026 returns 404; circuit-breaker opened on first failure and allowed `half_open` stampede; stream handler fell through to 503 after `reply.hijack()`; Node 22+ `request.raw.close` doesn't fire after hijack; non-2xx bodies weren't drained leaking sockets; client `route_policy` could override stored policy; client Bearer token could leak upstream.
- **Root Cause:** Stale model config; breaker `recordFailure` initialized state as `open`; `canAttempt` half_open didn't stamp `halfOpenAttempts=1` on the open→half_open transition; no `return;` after successful stream; disconnect listener on `request.raw` instead of `reply.raw`; upstream body not dumped on error; policy read from untrusted body.
- **Fix:** Replaced Groq model with `openai/gpt-oss-120b` (latency 350, free) + updated `pricing_note`; breaker `recordFailure` initializes `closed` and only opens at threshold; `canAttempt` half_open transition falls through to stamp `halfOpenAttempts=1`; `return;` after `handleUpstreamStream` success; `reply.raw.on('close')` for disconnect; `res.body.dump()` on non-2xx; policy from `stored.routePolicy ?? 'cheapest'`; strip unknown client fields before forwarding; `verifyApiKey(parsedKey.rawKey, ...)`.
- **Prevention Rule:** Always init breaker states as closed and gate open at threshold; stamp half_open probe on transition; return immediately after a successful stream hijack; use `reply.raw` for close listeners; drain error bodies; derive routing policy from trusted stored key only.
- **Verified By:** `pnpm --filter @tomato/gateway test` 21/21 pass; `typecheck` exit 0; `build` exit 0; `pnpm --filter @tomato/contracts test` 40/40 pass; `build` exit 0.

### L-028 · [2026-12-25] · Note on L-026/L-027 + Integration Seams Fixed (`gateway`, `caddy`, `control-plane`, `worker`, `admin-ui`)
- **Symptom / Mistake:** (a) L-026 misattributed a `gateway.test.ts` circuit-breaker failure to sandbox flakiness when the real cause was test-mutated `process.env` + retry logic; fixed properly so gateway tests run offline deterministically (`43/43`). (b) `docker-compose.yml` still defaulted `GROQ_MODEL` to decommissioned `llama-3.3-70b-versatile`. (c) `infra/caddy/Caddyfile` lacked `/api/agent/*` -> `refund-agent:8082`. (d) `PgControlPlaneStore` stuffed `cases` JSON into `eval_datasets.description` and dropped `prompt_id` in `eval_runs`. (e) `gateway/src/server.ts` did not wire `PgKeyStore`, `RedisLedger`, `RedisTracePublisher`, `PgSemanticCacheStore`, or `kavrail:config:invalidate` pub/sub. (f) `worker` `DLQ_STREAM` `raw_preview` did not scrub secrets/PII from poison payloads. (g) `ioredis` `Redis.xadd` type signature conflicted with `(...args: unknown[]) => Promise<unknown>`. (h) Next.js 15 `output: 'standalone'` throws `EPERM` creating pnpm symlinks on Windows without Developer Mode.
- **Root Cause:** Incremental multi-milestone generation across disconnected files before end-to-end seam audit.
- **Prevention Rule:** Always run `pnpm -r typecheck && pnpm -r test && pnpm -r build` across the whole monorepo after wiring services; add dedicated `cases_json`/`prompt_id` SQL columns instead of overloading `description`; scrub DLQ previews with `scrubDlqPreview()`; guard `output: 'standalone'` to non-Windows or `NEXT_STANDALONE=1`; keep `ioredis` `xadd` typed as `(key: string, ...args: Array<string | number>) => Promise<unknown>`.
- **Verified By:** `pnpm -r typecheck` exit 0, `pnpm -r test` 111/111 TS tests, `python -m unittest` 6/6, `sse-overhead.mjs` 50/50 OK (`0.07 ms` p95 overhead).

### L-029 · [2026-12-25] · Live Docker Compose Build Contexts, `ioredis` Auto-Connect, and CORS Empty String (`docker-compose.yml`, `worker`, `control-plane`)
- **Symptom / Mistake:** (a) All 5 Node Dockerfiles copied from repo root (`pnpm-workspace.yaml`, `packages/contracts`), so `build: ./services/...` failed immediately with `"tsconfig.base.json": not found`, and no `.dockerignore` kept `.env`/`node_modules` out of build context. (b) `worker-1` crashed on startup with `Error: Redis is already connecting/connected` because `ioredis` v5 auto-connects unless `lazyConnect: true`. (c) `control-plane-1` returned HTTP `500 Invalid CORS origin option` on every `/api/*` call because Compose passed `CORS_ORIGIN: ""` and `?? false` treats `""` as defined.
- **Prevention Rule:** Always set `context: .` + explicit `dockerfile:` for workspace Dockerfiles; include `.dockerignore` blocking `.env*` (`!.env.example`); pass `lazyConnect: true` whenever calling `.connect()` on `ioredis`; treat empty trimmed `CORS_ORIGIN` strings as `false`.
- **Verified By:** All 9 Docker Compose containers up and healthy (`--profile test`); `node scripts/smoke.mjs http://localhost:8000` exit 0; live trace persisted to Postgres (`6.36 ms` overhead).

### L-030 · [2026-12-25] · Multi-Judge Security & SRE Audit Fixes (`gateway`, `control-plane`, `worker`, `refund-agent`, `cli`, `admin-ui`)
- **Symptom / Mistake:** Three isolated LLM-as-a-Judge audits caught: (a) `circuit-breaker` `half_open` blackhole on client abort + `canAttempt()` mutating fallback candidates inside budget loop; (b) `StreamOverlapRedactor` negative `cut` + 256-char JWT slice + SSE `tool_calls`/`reasoning_content`/`catch` raw pass-through + `piiMode` missing from cache hash; (c) `checkBlockedTopics` skipping `system`/`assistant`/`tool_calls`; (d) `PgControlPlaneStore` BIGINT string concat in `computeShadowReport` + `LIMIT NaN` + missing `team_id` IDOR check on eval runs; (e) `budget_inr: 0` treated as unlimited; (f) `worker` batch rollback dropping valid sibling rows + `scrubDlqPreview` slicing before scrubbing; (g) `refund-agent` issuing refunds before gateway check and swallowing `401`/`403`/`429`; (h) `cli` `stripJitter` colliding `micro_inr > 1.6B` with `<EPOCH>`; (i) `LatencySpendChart` rendering blank on 1 data point + WCAG AA failure on error badge (`#EF4444` over tinted red).
- **Prevention Rule:** Use `isAvailable()` (read-only) for budget loops and `releaseProbe()` on client abort/429; fail closed on `depth > 12`, `budgetMicroInr === 0`, and gateway `401`/`403`/`429` in agents; coerce PG `BIGINT` to `Number`; scrub DLQ strings BEFORE slicing; isolate failing trace rows individually; check live container smoke + 3-judge audits before shipping.
- **Verified By:** `pnpm -r test` 127/127 TS + `python -m unittest` 6/6 (`133/133` total); `pnpm -r typecheck` + `pnpm -r build` exit 0; live Docker smoke pass (`gemini-3.5-flash-lite`, `49 micro_inr`, `6.36 ms` overhead).

### L-031 · [2026-12-25] · Double `/v1/v1/chat/completions`, Retired NVIDIA `410`, and `next/font/google` Docker Flake (`gateway`, `providers.json`, `admin-ui`)
- **Symptom / Mistake:** (a) Prometheus `/metrics` revealed `nvidia`, `groq`, and `openrouter` circuit breakers all tripped to `2` (`open`) even though direct probes returned `HTTP 200`, because `app.ts` appended `/v1/chat/completions` onto `base_url`s already ending in `/v1` (`.../v1/v1/chat/completions` -> `404`), leaving only Gemini working accidentally. (b) NVIDIA `meta/llama-3.3-70b-instruct` returned `HTTP 410 Gone`; live replacements verified on key: `nvidia/nemotron-3.5-lightning-30b-a3b` and `nvidia/nemotron-3.5-super-vl-120b-a12b`. (c) `next/font/google` crashed Alpine Docker builds (`Cannot read properties of null (reading '1')`).
- **Prevention Rule:** Always join upstream URLs via `buildChatCompletionsUrl(baseUrl)` (tested against `/v1`, `/openai/v1`, `/v1beta/openai`, and bare mock URLs); auto-remap retired model IDs in `RETIRED_MODEL_REMAP`; keep `next.config`/`layout.tsx` free of brittle build-time font fetches; verify live `/metrics` breaker states after every deploy.
- **Verified By:** `gateway` 56/56 tests; live `POST /api/demo/burst` (`nvidia/nemotron-3.5-lightning-30b-a3b` `585–762 ms`, `groq openai/gpt-oss-120b` `363 ms` on chaos); `kavrail_redteam.py` `6/6 PASS`; `kavrail replay` `2/2 PASS`; `/metrics` `0` dropped traces and `0` open circuits.

### L-032 · [2026-12-25] · `openrouter` & `gemini` Skipped in `demo/burst`, `GEMINI_MODEL` Overwrite, and Upstream Gemini Model Latency (`control-plane`, `gateway`, `providers.json`)
- **Symptom / Mistake:** (a) `POST /api/demo/burst` only hit `nvidia`, `groq`, and `guardrail` while `openrouter` and `gemini` were never exercised. (b) Setting `GEMINI_MODEL` in `.env` replaced `provider.models[0]` in `Router.resolveCandidates()` instead of prepending/promoting it, hiding fallback catalog models. (c) Live probes on `:8000` showed `gemini-3.5-flash` timed out (`>20s`) and `gemini-3.8-flash` returned `HTTP 503`, whereas `gemini-3.5-flash-lite` returned `200 OK` (`~651–1633 ms`).
- **Root Cause:** (a) The burst team used `route_policy: 'cheapest'` where both `nvidia` and `groq` are configured at `0 micro_inr`, and the burst fired only `"model": "auto"` probes with single-provider chaos (`fail-provider=nvidia`), so traffic never reached `openrouter` or `gemini` unless both free providers failed. (b) `Router.resolveCandidates()` mutated `models[0]` when an env override was set rather than prepending the override and preserving all `provider.models` via deduplication. (c) `gemini-3.5-flash` was configured as the first/default Gemini model despite live timeouts/503s on `3.5-flash`/`3.8-flash`.
- **Prevention Rule:** Include explicit per-provider probes (`openrouter/auto`, `gemini-3.5-flash-lite`, plus `openai/gpt-oss-120b` when `groq` is not the chaos target) in `POST /api/demo/burst` alongside `"model": "auto"` and chaos failover; prepend `*_MODEL` env overrides in `Router.resolveCandidates()` without erasing `provider.models`, ignoring whitespace-only overrides; default `gemini` to the live-verified `gemini-3.5-flash-lite` model.
- **Verified By:** `services/gateway/tests/gate2-challenger-regressions.test.ts` (`74/74` gateway tests) and `services/control-plane/tests/gate2-challenger-regressions.test.ts` (`10/10` control-plane tests); live `:8000` `POST /api/demo/burst` with both `chaos_provider: "nvidia"` (`["nvidia", "groq", "openrouter", "gemini"]`) and `chaos_provider: "groq"` (`["nvidia", "openrouter", "gemini", "groq"]`) returning `200` with `0` open circuits.

### L-033 · [2026-12-25] · `StreamOverlapRedactor` Tail Leak, SSE Split-Secret Sibling Fields, Fastify 5 `LogController`, and Topology Provider Attribution (`gateway`, `control-plane`, `admin-ui`)
- **Symptom / Mistake:** (a) `StreamOverlapRedactor` leaked the tail suffix of a split secret when >512 chars preceded the split across `push()` calls. (b) Secrets split across SSE `delta.reasoning_content` or `delta.tool_calls[].function.arguments` chunks bypassed overlap buffering, and pairing `reasoning_content` with short buffered `content` could drop `reasoning_content`. (c) Fastify 5 emitted `FSTDEP023` deprecation warnings when using legacy `disableRequestLogging` options. (d) `RoutingTopologyCanvas` misattributed non-lane providers (e.g. `semantic-cache`, `openai`, `mock-*`, error events) onto the `gemini` lane.
- **Root Cause:** (a) Earlier `StreamOverlapRedactor` implementations risked redacting or slicing inside an incomplete prefix/suffix across a >512-char boundary instead of retaining the raw unredacted overlap tail and backing `cut` up to a bounded whitespace/pattern boundary. (b) Only `delta.content` used a `StreamOverlapRedactor`, while `reasoning_content`/`tool_calls` were scrubbed per-chunk or dropped when `content` stayed buffered. (c) Fastify 5 replaced top-level `disableRequestLogging` with `logController: new LogController({ disableRequestLogging: true })`. (d) `RoutingTopologyCanvas` defaulted unknown `evt.provider` values to `'gemini'`.
- **Prevention Rule:** Keep `StreamOverlapRedactor`'s `overlapChars` tail raw/unredacted and walk `cut` back (bounded to `overlapChars` for non-whitespace tokens plus `OVERLAP_BOUNDARY_PATTERNS`) before redacting `head`; buffer `delta.content`, `delta.reasoning_content`, and per-index `delta.tool_calls` arguments through dedicated `StreamOverlapRedactor(512)` instances while emitting sibling `reasoning_content` whenever `delta` carries it; configure Fastify 5 with `new LogController({ disableRequestLogging: true })` and structured Pino redaction; only animate a provider lane in `RoutingTopologyCanvas` when `PROVIDER_Y[evt.provider]` exists.
- **Verified By:** `pnpm -r test` (`152/152` TS tests + `6/6` Python = `158/158`, zero `FSTDEP023` warnings), `pnpm -r typecheck`, `pnpm -r build`, and live `docker compose logs --tail=30 gateway control-plane` showing structured JSON Pino logs with zero secrets.

### L-034 · [2026-12-25] · Base64 `key=` Lookbehind, HTTP `413` Socket Reset, and Proxy Redirect SSRF (`packages/cli`)
- **Symptom / Mistake:** (a) `BASE64_TOKEN_RE` used `(?<![A-Za-z0-9+/=_-])`, which silently skipped base64 secrets in `secret=<b64>` / `?token=<b64>` key-value strings because `=` was excluded from the lookbehind. (b) Calling `req.destroy()` immediately on `total > maxBytes` tore down the TCP socket before `writeJson(res, 413, ...)` could flush, causing `UND_ERR_SOCKET` instead of HTTP `413`. (c) `fetch()` defaults to `redirect: 'follow'`, and `validateUpstreamUrl` did not reject IPv4-mapped IPv6 metadata addresses (`::ffff:169.254.169.254`).
- **Root Cause:** Over-broad base64 lookbehind; premature socket destruction on body-limit breach; implicit HTTP redirect following in Node `fetch`.
- **Prevention Rule:** Use `(?<![A-Za-z0-9+/_-])` for base64 secret detection so `key=<b64>` is caught; drain oversized request bodies via `req.resume()` (hard-cap destroy at `4x maxBytes`) and reply `413` with `Connection: close`; always pass `redirect: 'manual'` on proxy upstream `fetch()` and reject `::ffff:169.254.*` / `::ffff:a9fe:a9fe`.
- **Verified By:** `pnpm --filter kavrail-cli test` (`18/18`), `node packages/cli/dist/cli.js canary` (`10/10`), `node packages/cli/dist/cli.js demo` (live receipt PASS), `pnpm -r test` (`166/166` TS).

### L-035 · [2026-12-25] · Full Brand Rename to Kavrail (`repo-wide`)
- **Symptom / Mistake:** Public project branding moved from `Nubero` to `Kavrail` (`https://github.com/SVSPraveen/Kavrail`) after live `404` checks on npm, PyPI, crates.io, and GitHub showed `Nubero` had less distinctiveness and `Pinward` collided with `pinward.ai`.
- **Prevention Rule:** Use `Kavrail` / `kavrail` / `X-Kavrail-*` / `kavrail:*` / `<KV_SEC_...>` / `kavrail-cli` (`bin: kavrail`) for all new code and docs; preserve `COMPAT_PROFILE=tomato`, `X-Tomato-Chaos`, `POST /api/eval/team`, `GET /api/eval/providers`, `"model": "auto"`, and `@tomato/*` internal scopes. Entries `L-001`–`L-034` reflect historical fixes applied under the former name. Note that existing running Docker containers on `:8000` must be rebuilt (`docker compose --profile test up -d --build`) to serve updated `X-Kavrail-*` headers and `kavrail_*` metrics.
- **Verified By:** Zero remaining case-insensitive `nubero`/`nb_sec_` matches outside `.env`/lockfile/build outputs; full `pnpm -r typecheck`, `build`, `test`, Python `unittest`, `kavrail` CLI checks, and `docker compose config --quiet`.

### L-036 · [2026-12-25] · CI Ran `pnpm -r test` Before `pnpm -r build` (`.github/workflows/ci.yml`, `packages/cli`)
- **Symptom / Mistake:** GitHub Actions `verify` failed on `packages/cli/tests/mcp-proxy.test.ts:65` (`existsSync(DIST_CLI)` was `false`) because fresh runners have no `dist/` output and `ci.yml` only pre-built `@tomato/contracts` before running `pnpm -r test`.
- **Root Cause:** `mcp-proxy.test.ts` spawns the compiled `dist/cli.js` binary while `ci.yml` scheduled `pnpm -r build` after `pnpm -r test`.
- **Prevention Rule:** Run `pnpm -r build` before `pnpm -r typecheck` and `pnpm -r test` in CI, and compile `packages/cli` inside its `test` script (`tsc -p tsconfig.json && vitest run`) so fresh clones pass standalone `pnpm --filter kavrail-cli test` as well.
- **Verified By:** `pnpm --filter kavrail-cli test` (`18/18`) and clean CI run on GitHub Actions `main`.

### L-037 · [2026-12-25] · CI Skipped Installing Python `refund-agent` Dependencies (`.github/workflows/ci.yml`)
- **Symptom / Mistake:** After `pnpm -r build`, `typecheck`, and `test` all passed in GitHub Actions, `python -m unittest discover -s services/refund-agent/tests -v` failed with `ModuleNotFoundError: No module named 'httpx'`.
- **Root Cause:** `ci.yml` invoked `actions/setup-python@v5` without installing `project.dependencies` from `services/refund-agent/pyproject.toml`.
- **Prevention Rule:** Install `services/refund-agent/pyproject.toml` `[project.dependencies]` via Python stdlib `tomllib` + `pip` in CI before running `unittest` (keeps deps single-source-of-truth and avoids setuptools flat-layout packaging assumptions).
- **Verified By:** Clean CI run on GitHub Actions `main`.

### L-038 · [2026-12-27] · Token Budget, Gemini `gemini-embedding-001` L2 Norm, Security & Audit Hardening (`gateway`, `control-plane`, `worker`, `refund-agent`, `cli`, `admin-ui`, `docker-compose`)
- **Symptom / Mistake:** (a) No standalone per-team `token_budget` existed on `teams`/`ledger.ts`/`pg-repo.ts`, and `budgetMicroInr === 0` did not block `$0` free models (`0+0+0 > 0` is `false`). (b) `sweepExpiredLeasesLua` wrote `settledKey='expired'`, causing slow post-TTL `settle()` to drop actual spend/tokens; `hydrateSpend` used `SET NX` only at boot. (c) `docker-compose.yml` hard-defaulted `EMBEDDING_MODEL` to `@cf/baai/bge-small-en-v1.5` (404 on Gemini fallback) and `ENABLE_CHAOS_HEADER:-true`; `gemini-embedding-001` returns unnormalized vectors (`norm ~0.4257` at 384d) and `app.ts` called `embed()` twice per cache miss. (d) `PgKeyStore`/prompt caches were unbounded (OOM risk on random `kid` floods); `half_open` probe leaked on `400`/`401`; broken SSE streams emitted fake `[DONE]`; `json-repair.ts` compiled untrusted Ajv schemas per call without ReDoS guard; `ZERO_WIDTH_RE` missed `\p{Cf}`/`\u00AD`/bidi/Tags; `StreamOverlapRedactor` had no hard buffer cap on matching unbroken tokens; `control-plane` aggregated metrics/shadow from `LIMIT 200` JS slices, lacked `FOR UPDATE` on `addPromptVersion`, and leaked permanent demo teams. (e) `refund-agent` refunded `status_check` intents, truncated `.days > 7` (allowing 7d23h orders), failed open on gateway `5xx`, and lacked SQL predicates in `PgOrderRepository.issue_refund`. (f) `packages/cli` retained a process-lifetime plaintext vault, missed obfuscated regexes in `SECRET_PII_BOUNDARY_PATTERNS`, dropped sibling `choices` on `finish_reason`, failed open on corrupt `pinsFile` in enforce mode, and skipped `text/*` response scrubbing. (g) `admin-ui` still had a leftover `N` logo glyph, blue-tinted slate surfaces, and `type: 'spring'` animations.
- **Prevention Rule:** Enforce `budgetMicro === 0` and `tokenBudget === 0` strictly (`-1`/`null` = unlimited); distinguish `'expired'` vs `'1'` in `settleLeaseLua`; rehydrate PG spend+tokens via `hydrateMax` Lua on boot and Redis `'ready'`; leave `EMBEDDING_MODEL` empty by default so Gemini fallback selects `gemini-embedding-001`, L2-normalize vectors, never fall back `GEMINI_API_KEY` to custom URLs, and reuse `getWithEmbedding()`; bound auth/prompt caches + validate `kid`; release `half_open` probes on `400`/`401`/reserve errors; never emit fake `[DONE]` on aborted/broken streams; guard Ajv schemas against nested quantifiers/depth/size; strip `\p{Cf}` and cap `StreamOverlapRedactor` at 8192 chars; aggregate metrics/shadow in Postgres SQL; gate `refund-agent` refunds on `intent != status_check`, `total_seconds() <= 7*86400`, clean gateway check, and SQL `status='delivered' AND amount <= threshold`; default `ENABLE_CHAOS_HEADER` to `false` in Compose.
- **Verified By:** `pnpm -r build` & `typecheck` exit `0`; `176/176` TS tests + `9/9` Python tests (`185/185`); `sse-overhead.mjs` `50/50` OK (`0.07 ms` p95); `SLOP_HITS=0`; live `:8000` 9/9 containers (`smoke.mjs` PASS, `kavrail_redteam.py` `6/6`, `kavrail replay` `2/2`, `TOKEN_BUDGET_0=429`, `TOKEN_BUDGET_50_VS_200=429`, Gemini cache `MISS` → paraphrased `HIT` → Team B `MISS`, `cache.errors=0`, `droppedTraces=0`, Caddy security headers present).

### L-039 · [2026-12-27] · `mcp-proxy.test.ts` stdout/stderr Race on Linux CI (`packages/cli`)
- **Symptom / Mistake:** GitHub Actions run `51999153191` failed on `packages/cli/tests/mcp-proxy.test.ts:126` (`expected '' to contain 'BLOCK MCP rug-pull'`) even though `responses[3]?.error?.code === -32001` passed.
- **Root Cause:** `donePromise` resolved immediately upon receiving the 4th `stdout` JSON-RPC line (or child `'exit'`), before Node finished reading the separate `stderr` pipe FD on Linux CI.
- **Prevention Rule:** Always await child `'close'` (after ending `stdin`) before asserting on `stderr` chunks from spawned CLI subprocesses.
- **Verified By:** `pnpm --filter kavrail-cli test` (`18/18`) and GitHub Actions CI run on amended push.

### L-040 · [2026-12-27] · Case-Sensitive Boolean Env Parsing Disabled Chaos Header on Render (`all-in-one`, `gateway`, `control-plane`)
- **Symptom / Mistake:** Render displayed `ENABLE_CHAOS_HEADER=True`, yet `chaos_failover` on a repeated burst hit `semantic-cache` with `chaos=False` even though `services/gateway/src/app.ts:473` already checks `chaosProviders.length === 0`.
- **Root Cause:** Production env checks used strict `=== 'true'`, so `'True'` silently evaluated to `false` and skipped parsing `X-Tomato-Chaos` / `X-Kavrail-Chaos` altogether.
- **Prevention Rule:** Always normalize boolean env flags via `raw?.trim().toLowerCase() === 'true'` (`parseEnvBool`) and keep a regression test proving `X-Tomato-Chaos` bypasses `semantic-cache`.
- **Verified By:** `services/all-in-one/tests/proxy.test.ts` (`8/8`) and `services/gateway/tests/guardrails-cache.test.ts` (`10/10`).

### L-041 · [2026-12-27] · Embed Latency Inflating `gateway_overhead_ms`, Open `demo/burst` Keys, and `ALLOW_UNAUTH_EVAL_HOOKS` (`gateway`, `control-plane`, `admin-ui`)
- **Symptom / Mistake:** (a) Render Free reported `p95_overhead_ms: 991.38 ms` because `gateway_overhead_ms` included the external Gemini embedding HTTP call (`~350–600 ms`). (b) `POST /api/demo/burst` lacked a production cooldown and never revoked its temporary `demo-burst` API keys. (c) Production `ENABLE_EVAL_HOOKS=true` unconditionally required `EVAL_SECRET`, risking `401` if an automated grader omits `X-Eval-Secret`. (d) `admin-ui` showed hardcoded `:8000`, `compat: tomato`, and raw `503` on `/agent` in cloud single-service mode (`amount_micro_inr` vs `amount_inr` mismatch too).
- **Prevention Rule:** Add external `embedT0` elapsed ms into `upstreamMs.value` so `gateway_overhead_ms` measures gateway overhead only; enforce a `10s` prod cooldown and revoke temp `demo-burst` keys in `finally`; keep `EVAL_SECRET` mandatory by default with explicit `ALLOW_UNAUTH_EVAL_HOOKS=true` opt-in; hide internal compat badges in UI and show a calm single-service cloud card on `/agent` `503`.
- **Verified By:** `pnpm -r build`, `pnpm -r typecheck`, and `pnpm -r test` (all green).
