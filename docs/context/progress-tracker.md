# Progress Tracker — Kavrail (`COMPAT_PROFILE=tomato`)

## Verification & Hardening Status
- [x] **Milestone 1** — Monorepo scaffold, `packages/contracts` (42/42), `infra/` (Caddy + migrations + Compose + `.dockerignore`), `services/mock-provider` (10/10), Apache-2.0 `LICENSE` (`SVS Praveen`)
- [x] **Milestone 2** — `services/gateway` core (HMAC auth, routing `nvidia` #1 + `gemini-3.5-flash-lite` + `groq` `openai/gpt-oss-120b` + `openrouter/auto`, `Router.resolveCandidates()` non-destructive env override, fallback, circuit breaker w/ `isAvailable()`/`releaseProbe()`, chaos isolation, WHATWG SSE)
- [x] **Milestone 3** — Redis Lua lease ledger (`budgetMicroInr: 0` enforced, `Math.min` RPM, `kavrail:leases:expiry` `ZSET` sweeper + PG spend hydration on boot), fire-and-forget `RedisTracePublisher`, `services/worker` (per-row poison isolation + pre-slice DLQ PII scrub + `lazyConnect`)
- [x] **Milestone 4** — Multi-surface PII firewall (NFKC, Verhoeff Aadhaar, PAN, phone, email, Luhn card, `gsk_`/`sk-or-`/`nvapi-`/`AIza`/`JWT`/DB URLs, `depth > 12` fail-closed, 512-char raw-tail `StreamOverlapRedactor` across `content`, `reasoning_content`, and `tool_calls`, sibling `reasoning_content` preservation), blocked topics across all roles, JSON-schema 1 metered repair retry w/ `X-Kavrail-Json-Valid`, team-scoped `pgvector` cache (`piiMode: 'off'` bypass)
- [x] **Milestone 5** — `services/control-plane` (10/10, Fastify 5 `LogController` + redacted Pino JSON logs, CORS fixed, IDOR check, `ADMIN_API_TOKEN`/prod `EVAL_SECRET` guards, `BIGINT` coercion, `LIMIT NaN` guard, all-4-provider `POST /api/demo/burst`), `idx_prompt_versions_live` + `FOR UPDATE` prompt promote, `eval-runner` (fence strip + timeout + cost header) + `eval-consumer` (12/12 worker total), `ShadowDispatcher(8)`
- [x] **Milestone 6** — `services/refund-agent` (6/6 Python `unittest`): LangGraph supervisor + 3 subgraphs, `PgOrderRepository` atomic PG refund updates (`ORD-1004` `refunded` / `RFD-EXISTING` verified live), fail-closed on gateway `401`/`403`/`429` before issuing refunds, explicit `expired` check, deterministic policy tamper guard
- [x] **Milestone 7** — `apps/admin-ui` (7 pages, team/prompt/eval write forms, `RoutingTopologyCanvas` strict provider-lane attribution, single-point bar chart, WCAG AA `--status-err-text`, loading/error/empty separation, Copy key, template preview + confirm promote, keyboard/a11y polish), `packages/cli` v0.2.0 (`18/18` — zero-dep standalone loopback OpenAI/Anthropic proxy, `stdio` MCP wrapping proxy w/ persisted SHA-256 pins, loop breaker, obfuscation-aware `ReversibleVault`, `MicroBudgetCap`, secret-free JSONL audit log, `canary` 10/10, live `demo`, `replay`, `self-mcp`), `skills/kavrail/` (4 skills), `SECURITY.md`, `CONTRIBUTING.md`, `.github/workflows/ci.yml`
- [x] **Gate 1 & Gate 2 Re-Verification + Live Docker Stack (`http://localhost:8000`)**
  - All 9 Docker Compose containers running cleanly (`admin-ui-1`, `caddy-1`, `control-plane-1`, `gateway-1`, `mock-provider-1`, `postgres-1` healthy, `redis-1` healthy, `refund-agent-1`, `worker-1`), with `GET /metrics` exposed on `:8000` (`kavrail_dropped_traces_total 0`, zero open breakers across all 4 providers) and structured JSON Pino logs with zero leaked secrets or `FSTDEP023` warnings.
  - `POST /api/demo/burst` verified live exercising all 4 providers (`nvidia`, `groq`, `openrouter`, `gemini`) + `guardrail` `403` under both `chaos_provider: "nvidia"` and `chaos_provider: "groq"`.
  - `node scripts/smoke.mjs http://localhost:8000` **PASS**, `python tools/redteam/kavrail_redteam.py http://localhost:8000` **6 / 6 PASS**, `node packages/cli/dist/cli.js replay examples/cassette-smoke.json http://localhost:8000` **2 / 2 PASS**.
- [x] **Automated Suite & Load Test (`166 / 166` TS freshly verified; `6 / 6` Python unchanged):**
  - `pnpm -r test`: **21 files / 166 TS tests passed** (`packages/contracts`: 42, `packages/cli`: 18, `services/mock-provider`: 10, `services/gateway`: 74, `services/worker`: 12, `services/control-plane`: 10).
  - `python -m unittest discover -s services/refund-agent/tests -v`: **6 / 6 passed** (prior run, unchanged).
  - `pnpm -r typecheck` (7/7 TS packages) & `pnpm -r build` (7/7 TS packages + Next.js `10/10` static pages) exit `0`.
  - `node packages/cli/dist/cli.js canary`: **10 / 10 passed**; `node packages/cli/dist/cli.js demo`: **all 6 live checks PASS** (exit `0`).
  - `node scripts/loadtest/sse-overhead.mjs`: `50 / 50` OK (`0` failed), `wall_ms: 302.3`, `gateway_overhead_p50_ms: 0.1`, `gateway_overhead_p95_ms: 0.23` (`<50 ms` p95 pass).

## Resolved Follow-Ups
- [x] Wire `PgOrderRepository` in `services/refund-agent` (`orders.py`) — wired in `main.py` + `orders.py` (`ORD-1004` `status: "refunded"`, `refund_ref: "RFD-EXISTING"` verified on `:8000/api/agent/orders`).
- [x] Add Redis `ZSET` sweeper (`kavrail:leases:expiry`) + Postgres spend hydration on Redis restart, and expose `GET /metrics` on `:8000`.
- [x] Fix `GROQ_MODEL`, `OPENROUTER_API_KEY`, `GEMINI_MODEL`, and `POST /api/demo/burst` so all 4 configured providers (`nvidia`, `groq`, `openrouter`, `gemini`) succeed and can be exercised live on `:8000`.
- [x] Add Admin UI write forms (team policy/budget/RPM/topics/PII/shadow edit, prompt v2 creation, eval dataset & run creation/inspection).
- [x] Enable structured Pino request/response JSON logging in `gateway` and `control-plane` using Fastify 5 `LogController` (zero `FSTDEP023` warnings, zero secret/prompt leakage).

- [x] **Standalone zero-Docker CLI proxy & MCP `stdio` wrapper (`packages/cli` v0.2.0):** Zero runtime npm deps; loopback `127.0.0.1` OpenAI `/v1/chat/completions` & Anthropic `/v1/messages` proxy (`warn` default / `--mode enforce`, 512-char overlap SSE redaction, SSRF guard w/ `redirect: 'manual'`, integer `MicroBudgetCap`), real `stdio` MCP proxy (`shell: false`, persisted `0o600` SHA-256 pins, loop breaker `-32002`, rug-pull block `-32001`, bidirectional scrub, pure JSON-RPC stdout), NFKC/zero-width/URL/JSON-escape/base64 vault + Verhoeff/Luhn, secret-free JSONL audit log, `canary` (10/10), and live `demo`.

## Honest Remaining Gaps
- **External embedding configuration (`pgvector` semantic cache):** Tenant-isolated semantic cache is implemented and ready, but stays inert by default (`kavrail_cache_hits_total 0`) unless `EMBEDDING_PROVIDER_URL` and `EMBEDDING_API_KEY` are configured.
- **README visual captures:** Add recorded Admin UI screenshots / 10–15s switchboard GIF to `README.md`.
- **npm publishing & Git push:** Workspace is not yet a git repository (`git init -b main`, verify `.env` ignored, push via `gh auth login`), and `kavrail-cli` is not yet published to npm for `npx` zero-clone usage.
