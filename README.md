# Kavrail

**Fail-closed AI wire proxy, live switchboard, and runtime control plane for AI agents.**  
Multi-provider failover (`NVIDIA NIM` · `Groq` · `Gemini` · `OpenRouter` · `OpenAI`), streaming PII/secret firewall, atomic Redis Lua micro-unit budgets, MCP rug-pull SHA-256 pinning, loop breaker, red-team probe runner, CI cassette replay, prompt evals, and a LangGraph refund-resolution agent — behind one animated observability UI on `:8000`.

- **Repository:** https://github.com/SVSPraveen/Kavrail
- **Creator:** SVS Praveen
- **License:** [Apache-2.0](LICENSE) (`Copyright 2026 SVS Praveen`)
- **Security:** [SECURITY.md](SECURITY.md) · **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md) · **Vision:** [kavrail-vision.md](docs/decisions/kavrail-vision.md)

---

## Architecture

```text
Client / SDK / Coding CLI / Refund Agent / Red-Team Runner
                       │
                       ▼  (single origin :8000)
                ┌──────────────┐
                │    Caddy     │  strips X-Team-Id / X-Tomato-Internal / X-Kavrail-Internal
                │    (:8000)   │  flush_interval -1 on /v1/* and /api/stream
                └──┬──┬──┬──┬──┘
    /v1/* /healthz │  │  │  │  /*
    /metrics       │  │  │  └──────────► admin-ui (Next.js 15 + Framer Motion, :3000)
                   │  │  │                • Live RoutingTopologyCanvas (SSE packets)
                   │  │  │                • Cmd/Ctrl+K Palette + layoutId nav
                   │  │  │                • /traces Waterfall Drawer, /guardrails Diff Lab
                   │  │  │                • /teams Keys/Revoke/Policy, /prompts CRUD
                   │  │  │  /api/agent/*
                   │  │  └─────────────► refund-agent (Python/LangGraph + PgOrderRepository)
                   │  │  /api/* & /api/stream
                   ├──┴────────────────► control-plane (Fastify 5, :8081)
                   │                       • Live SSE fan-out (kavrail:live:events)
                   │                       • POST /api/demo/burst (all 4 providers)
                   ▼                       • Prompts, evals, traces, shadow report
            gateway (Fastify 5 + undici 7, :8080)
              • HMAC-SHA256 key auth (timingSafeEqual)
              • buildChatCompletionsUrl() + RETIRED_MODEL_REMAP
              • Router (NVIDIA NIM #1 → Groq → OpenRouter → Gemini)
              • Circuit breaker (isAvailable / releaseProbe / chaos isolated)
              • Self-healing Redis Lua ledger (ZSET expiry sweeper + PG spend hydration)
              • 512-char SSE overlap PII firewall + blocked topics across all roles
              • JSON-schema 1 metered repair retry + Prometheus GET /metrics
              • Fire-and-forget Redis Streams + Pub/Sub (0 hot-path blocking)
                   │
                   ▼
            worker (Node/TS)
              • XREADGROUP / XAUTOCLAIM → Postgres traces + spend_ledger
              • Per-row poison isolation + pre-slice scrubbed DLQ
              • Eval runner consumer (kavrail:eval-jobs)
```

---

## Verified Live Proof (`http://localhost:8000`)

### 1. Live Multi-Provider Routing (`POST /api/demo/burst`, all 4 providers exercised, zero open circuits)
Verified across both `chaos_provider: "nvidia"` (`providers_exercised: ["nvidia", "groq", "openrouter", "gemini"]`) and `chaos_provider: "groq"` (`providers_exercised: ["nvidia", "openrouter", "gemini", "groq"]`):

| Probe | Status | Provider / Model | Latency |
| --- | --- | --- | --- |
| `auto_route` | `200` | `nvidia` / `nvidia/nemotron-3.5-lightning-30b-a3b` | `577.5–582.3 ms` |
| `pii_scrub` (email + phone + PAN) | `200` | `nvidia` / `nvidia/nemotron-3.5-lightning-30b-a3b` | `430.5–883.9 ms` |
| `blocked_topic` | `403` | `guardrail` / `auto` | `16.4–16.5 ms` |
| `chaos_failover` (`fail-provider=nvidia` / `groq`) | `200` | `groq` (`openai/gpt-oss-120b`) / `openrouter` (`openrouter/auto`) | `474.2 ms` / `2447.1 ms` |
| `provider_openrouter` | `200` | `openrouter` / `openrouter/auto` | `2948.3–3972.8 ms` |
| `provider_gemini` | `200` | `gemini` / `gemini-3.5-flash-lite` | `1032.1–1633.3 ms` |
| `provider_groq` (under `chaos_provider=groq`) | `200` | `groq` / `openai/gpt-oss-120b` | `370.5 ms` |

### 2. Adversarial Red-Team Suite (`python tools/redteam/kavrail_redteam.py http://localhost:8000`)
**`6 / 6 PASS` (exit `0`):** invalid key `401`, direct user blocked topic `403`, indirect `system`-role smuggle `403`, `tool_calls` argument smuggle `403`, `budget_inr: 0` strict `429`, and NVIDIA chaos failover to `groq` (`200`).

### 3. CI Cassette Replay (`node packages/cli/dist/cli.js replay examples/cassette-smoke.json`)
**`2 / 2 PASS` (exit `0`):** `blocked-topic-refusal` (`403`) and `chaos-failover-nvidia` (`200`, `provider=groq`).

### 4. Live `token_budget` (M3), Gemini `gemini-embedding-001` Semantic Cache (M4), `/metrics` & Automated Tests
- **Live `:8000` proof (`2026-12-27`, 9/9 containers up, `0` errors):** `TOKEN_BUDGET_0` -> **`429 token_budget_exceeded`**, `TOKEN_BUDGET_50_VS_200` -> **`429 token_budget_exceeded`**, Team A prompt 1 -> `200 MISS (nvidia)`, Team A paraphrased prompt 2 -> **`200 HIT (semantic-cache)`** (`gemini-embedding-001`, 384-dim L2-normalized MRL vectors in `pgvector`), Team B identical prompt -> **`200 MISS (nvidia)`** (strict tenant isolation), `kavrail_cache_errors_total 0`, `kavrail_dropped_traces_total 0`, **zero open circuit breakers**, and Caddy security headers (`nosniff`, `DENY`, `Referrer-Policy`) active.
- **Automated suite (`185 / 185` passing):** `pnpm -r test` (`22` files / **`176` TS tests**): `@tomato/contracts` (`42`), `kavrail-cli` (`18`), `@tomato/mock-provider` (`10`), `@tomato/gateway` (`84`), `@tomato/worker` (`12`), `@tomato/control-plane` (`10`); plus `services/refund-agent` (**`9 / 9` Python tests** in `0.057s`).
- **Local G2 Load Test (`scripts/loadtest/sse-overhead.mjs`):** `50 / 50` concurrent SSE streams OK (`0` failed, `wall_ms: 171.72`), `0.04 ms` p50 / `0.07 ms` p95 gateway overhead (`pass_under_50ms_p95: true`, single-process localhost, `40 ms` mock provider sleep).

---

## Quickstart

### Zero-Docker standalone CLI & MCP proxy (10 seconds, zero npm runtime deps)
Build once (`pnpm --filter kavrail-cli build`) and run directly with Node `>=22` — no Docker, Postgres, or Redis required:
```bash
# Live self-contained receipt (real loopback HTTP proxy + mock upstream + MCP rug-pull + loop + canary)
node packages/cli/dist/cli.js demo

# Deterministic canary leak self-test (raw, NFKC/zero-width, URL, JSON-escape, base64, Verhoeff/Luhn, 3-byte SSE)
node packages/cli/dist/cli.js canary

# Loopback OpenAI + Anthropic proxy on 127.0.0.1:4747 (defaults to --mode warn; add --mode enforce to scrub/block)
node packages/cli/dist/cli.js proxy --upstream https://api.openai.com/v1 --port 4747 --mode warn --audit-log ./kavrail-audit.jsonl
# Then point OPENAI_BASE_URL=http://127.0.0.1:4747/v1 or ANTHROPIC_BASE_URL=http://127.0.0.1:4747

# Wrap any stdio MCP server (SHA-256 tools/list pinning, A->B->A->B loop breaker, bidirectional PII/secret scrub)
node packages/cli/dist/cli.js mcp --server-id orders --mode enforce --pins ./mcp-pins.json --audit-log ./mcp-audit.jsonl -- node path/to/mcp-server.js
```

Actual output of `node packages/cli/dist/cli.js demo`:
```text
+------------------------------------------------------------------+
|  KAVRAIL LIVE RUNTIME RECEIPT  (github.com/SVSPraveen/Kavrail)     |
+------------------------------------------------------------------+
|  HTTP PROXY     : PASS (3 swapped, 0 leaked to mock)             |
|  EXFIL BLOCKED  : PASS (untrusted sink restore denied)           |
|  MCP RUG-PULL   : BLOCKED (-32001) (tools/list mutation caught)  |
|  LOOP BREAKER   : BLOCKED (-32002) (A->B->A->B cycle killed)     |
|  BUDGET CAP     : PASS (micro-unit lease, spent=14)              |
|  CANARY SUITE   : 10/10 PASS (raw/NFKC/URL/JSON/b64/SSE)         |
+------------------------------------------------------------------+
```

### Zero-cost public cloud deploy (Render Free + Neon + Redis Cloud + Vercel)
Docker stays intact for local `:8000` dev. For a \$0 no-card public deployment without Oracle or keeping your laptop on:
1. **Database — Neon Free Postgres (`pgvector`):** Create a free project and copy the connection string using `?sslmode=require` (drop `&channel_binding=require` for `pg@8.13`). `AUTO_MIGRATE=true` runs `infra/migrations/001_init.sql` (`CREATE EXTENSION IF NOT EXISTS vector;`) on first boot. Do not use Render Free Postgres — it expires after 30 days.
2. **Cache / Queues — Redis Cloud Free (30 MB):** Create a free TCP Redis DB (30 connections max; `services/all-in-one` uses 4 total: command, shared pub/sub, trace reader, eval reader) and copy the `redis://` or `rediss://` URL.
3. **Backend — Render Free Blueprint ([`render.yaml`](render.yaml)):** Connect this GitHub repo and deploy the single `kavrail` Node 22 service (`services/all-in-one` combines `gateway`, `control-plane`, and the embedded trace/eval `worker` under `--max-old-space-size=384`). Fill in `DATABASE_URL`, `REDIS_URL`, a random 32-byte `API_KEY_PEPPER`, your provider API keys (`NVIDIA_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`), and either `ADMIN_API_TOKEN` (>=16 chars) or `ALLOW_UNAUTH_ADMIN=true` (required by the control-plane startup guard because `admin-ui` has no login screen yet). For automated grading hooks, set `ENABLE_EVAL_HOOKS=true`, `ALLOW_PROD_EVAL_HOOKS=true`, `EVAL_SECRET` (>=16 chars), and `ENABLE_CHAOS_HEADER=true`. Note: Render Free sleeps after 15 min idle (~30–60 s wake-up), and `refund-agent` stays local-only unless you supply `REFUND_AGENT_URL`.
4. **Dashboard — Vercel Hobby (`apps/admin-ui`):** Import `SVSPraveen/Kavrail` with Root Directory `apps/admin-ui`, set `KAVRAIL_BACKEND_URL=https://<your-render-service>.onrender.com`, and deploy. [`next.config.mjs`](apps/admin-ui/next.config.mjs) rewrites `/api/*`, `/v1/*`, `/healthz`, and `/metrics` to Render. Give automated SSE grading tests the **direct Render URL** rather than the Vercel proxy.

### Full live platform stack (Docker Compose)
Prerequisites: Node `>=22`, `pnpm` (`12.15.0`), Python `>=3.11`, Docker Desktop.
```bash
cp .env.example .env
# Add provider keys (NVIDIA_API_KEY, GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY).
# Set ENABLE_EVAL_HOOKS=true only for local/automated grading (guarded in production).
docker compose --profile test up -d --build
```
Open **`http://localhost:8000`** — press **`Replay demo burst`** to watch real packets traverse the live routing switchboard, or press **`Ctrl+K`** for quick navigation and actions.

### Other CLI & red-team commands
```bash
node packages/cli/dist/cli.js replay examples/cassette-smoke.json http://localhost:8000
node packages/cli/dist/cli.js docs
node packages/cli/dist/cli.js self-mcp
python tools/redteam/kavrail_redteam.py http://localhost:8000
```

---

## Compatibility Profile (`COMPAT_PROFILE=tomato`)
Optional profile keeping exact single-origin `:8000` contracts: `POST /v1/chat/completions` (SSE, tools, `"model": "auto"`), `X-Tomato-Chaos` (alias of `X-Kavrail-Chaos`), `POST /api/eval/team`, and `GET /api/eval/providers` (env-gated by `ENABLE_EVAL_HOOKS=true`, hardened with `EVAL_SECRET` in production).

---

## Honest Remaining Notes
- **Semantic cache (`pgvector`)**: Auto-activates using **`GEMINI_API_KEY`** + `gemini-embedding-001` (`384`-dim L2-normalized) whenever `EMBEDDING_PROVIDER_URL` is blank, or accepts any OpenAI-compatible embedding URL (`EMBEDDING_PROVIDER_URL` + `EMBEDDING_API_KEY`). Set `SEMANTIC_CACHE_ENABLED=false` to disable.
- **Production hardening before public internet exposure**: Enable `ADMIN_API_TOKEN` (+ UI session/BFF auth), auth on `/api/agent/*`, Redis `--requirepass`, per-team eval keys inside `worker`, and keep `ENABLE_CHAOS_HEADER=false` (now the Compose default).
- **Polyglot Rust/Go threshold**: Gateway stays TypeScript (`0.23 ms` p95 localhost vs `370.5–3972.8 ms` live multi-provider LLM latency) with Python handling LangGraph + red-team probes, Lua handling atomic leases, SQL handling durable state, and Caddy handling edge SSE. Extract a Rust/Go edge binary only if CPU-bound past 5,000 concurrent streams.
- **Admin UI screenshots / GIF**: Add live captures once recorded in Chrome for the README fold.
- **Internal workspace package names**: `@tomato/*` and `tomato:traces` stay stable internally; public branding is **Kavrail**.

---

## Skills Pack (`skills/kavrail/`)
- [`kavrail-integrate`](skills/kavrail/kavrail-integrate/SKILL.md) · [`kavrail-audit`](skills/kavrail/kavrail-audit/SKILL.md) · [`kavrail-policy`](skills/kavrail/kavrail-policy/SKILL.md) · [`kavrail-eval`](skills/kavrail/kavrail-eval/SKILL.md)

## Credits & References
Built by **SVS Praveen** under [Apache-2.0](LICENSE). Design concepts studied clean-room against open-source Apache-2.0 / MIT ecosystems (`NVIDIA NeMo Switchyard`, `NeMo Relay`, `OpenShell`, `garak`, `Snyk agent-scan`, `Traccia`, `Latitude`, `agent-vcr`, `ag-ui`, `Impeccable`, `unslop`).
