# Session Memory (`memory.md`)
> Managed by `/remember` (`save` / `restore`).

## Last Updated
`2026-12-27` — Kavrail LIVE on `http://localhost:8000` (9/9 Docker containers healthy, public GitHub `SVSPraveen/Kavrail`, `185 / 185` tests passing, `0.07 ms` p95 localhost overhead, `token_budget` `429` + Gemini `gemini-embedding-001` 384d semantic cache `HIT`/`MISS` verified live, `/unslop` `SLOP_HITS=0`).

## Verified Live State
- **All-4-Provider `POST /api/demo/burst`:**
  - `chaos_provider: "nvidia"` (`team_94626661512b`): `auto_route` (`200`, `nvidia`, `577.5 ms`), `pii_scrub` (`200`, `nvidia`, `883.9 ms`), `blocked_topic` (`403`, `guardrail`, `16.5 ms`), `chaos_failover` (`200`, `groq`, `474.2 ms`), `provider_openrouter` (`200`, `openrouter`, `2948.3 ms`), `provider_gemini` (`200`, `gemini`, `gemini-3.5-flash-lite`, `1633.3 ms`).
  - `chaos_provider: "groq"` (`team_589bc1826c5e`): `auto_route` (`200`, `nvidia`, `582.3 ms`), `pii_scrub` (`200`, `nvidia`, `430.5 ms`), `blocked_topic` (`403`, `guardrail`, `16.4 ms`), `chaos_failover` (`200`, `openrouter`, `2447.1 ms`), `provider_openrouter` (`200`, `openrouter`, `3972.8 ms`), `provider_gemini` (`200`, `gemini`, `1032.1 ms`), `provider_groq` (`200`, `groq`, `370.5 ms`).
- **Gateway & Control-Plane Hardening (`L-031`–`L-033`):** `Router.resolveCandidates()` prepends `*_MODEL` env overrides without replacing `provider.models`; Gemini defaults to `gemini-3.5-flash-lite`; `StreamOverlapRedactor` keeps its 512-char overlap tail raw and covers SSE `content`, `reasoning_content`, and `tool_calls` while preserving sibling `reasoning_content`; Fastify 5 `LogController` emits structured Pino JSON logs with zero `FSTDEP023` warnings and zero secrets/prompts/auth headers in `docker compose logs`.
- **Live `:8000` Verification:**
  - `node scripts/smoke.mjs http://localhost:8000`: PASS (`providers: nvidia, groq, openrouter, gemini`, blocked-topic `403`, chaos failover `groq`).
  - `python tools/redteam/kavrail_redteam.py http://localhost:8000`: **`6 / 6 PASS`** (exit `0`).
  - `node packages/cli/dist/cli.js replay examples/cassette-smoke.json http://localhost:8000`: **`2 / 2 PASS`** (exit `0`).
  - `/healthz` & `/metrics`: `kavrail_dropped_traces_total 0`, **zero open circuit breakers** (`nvidia`, `groq`, `openrouter`, `gemini` all `state: "closed"`), `GET /api/agent/orders` verified `ORD-1004` (`status: "refunded"`, `refund_ref: "RFD-EXISTING"`).
  - `COMPAT_PROFILE=tomato` contracts verified on `:8000`: `GET /api/eval/providers`, `POST /api/eval/team`, `X-Tomato-Chaos: fail-provider=nvidia` -> `groq`, unknown model -> `nvidia`.
- **Automated Tests & Build:**
  - **`185 / 185` passing** (`176` TS + `9` Python): `contracts` `42`, `cli` `18`, `mock-provider` `10`, `gateway` `84`, `worker` `12`, `control-plane` `10`, `refund-agent` `9` (`0.057s`).
  - `pnpm -r build` & `pnpm -r typecheck` (`7/7` TS packages + Next.js `10/10` static pages) exit `0`.
  - `node scripts/loadtest/sse-overhead.mjs`: `50 / 50` OK (`0` failed), `0.04 ms` p50 / `0.07 ms` p95 localhost overhead (`wall_ms: 171.72`).
  - Live `:8000` proof (`2026-12-27`): `smoke.mjs` PASS, `kavrail_redteam.py` `6/6`, `kavrail replay` `2/2`, `TOKEN_BUDGET_0=429`, `TOKEN_BUDGET_50_VS_200=429`, Gemini semantic cache `MISS` → paraphrased `HIT` → Team B `MISS` (`errors=0`, `droppedTraces=0`), Caddy `nosniff`/`DENY`/`Referrer-Policy` headers verified.
- **UI:** `RoutingTopologyCanvas` driven by `EventSource('/api/stream')` with strict provider-lane attribution and chaos-fail selector, `SpringNumber`, `CommandPalette` (`Ctrl+K`), `layoutId` active nav, `/traces` waterfall drawer, `/guardrails` diff lab, `/teams` key list/revoke + policy/budget/RPM/topics/PII/shadow edit forms, `/prompts` v1/v2 creation, promote, and eval dataset/run forms.

## Remaining Optional / OSS Steps
1. Configure `EMBEDDING_PROVIDER_URL` + `EMBEDDING_API_KEY` if activating `pgvector` semantic cache in deployment.
2. Record a 10–15s switchboard GIF/screenshots for `README.md`.
3. Initialize git and push in clean commits (`git init -b main`, verify `.env` ignored, `gh auth login`), then optionally publish `kavrail-cli` to npm for zero-clone `npx` usage.
