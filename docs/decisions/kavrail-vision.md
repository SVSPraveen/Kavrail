# Kavrail v2.0 — Full Open-Source Vision, Council Synthesis & Architecture (`2026-12-25`)

- **Repository:** `https://github.com/SVSPraveen/Kavrail`
- **Creator:** SVS Praveen
- **License:** Apache-2.0 (`Copyright 2026 SVS Praveen`)
- **Compatibility Profile:** `COMPAT_PROFILE=tomato` preserves exact AccioJob endpoints (`POST /v1/chat/completions`, `X-Tomato-Chaos`, `/api/eval/team`, `/api/eval/providers`, `"model": "auto"`) without limiting Kavrail to a hackathon scope.

## Defensible Open-Source Positioning
Clean-room comparison against the reference ecosystems studied read-only in `Veera/knowledge/`:
- **Switchyard / NeMo-Relay / LiteLLM:** Route or trace models, without MCP rug-pull SHA-256 pinning, streaming reversible secret vaults, or live micro-unit lease caps.
- **Traccia / Langfuse / Latitude:** Observe or evaluate after spend/data leaves localhost.
- **agent-scan / garak / Anonymizer:** Offline scanners or batch CLI anonymizers, not live enforcing wire proxies.
- **OpenShell / agent-vcr / ag-ui:** Kernel sandboxes, filesystem undo, or UI protocols — none unite runtime LLM/MCP enforcement + live oscilloscope observability + CI cassette replay on one port (`:8000`).

> **Kavrail's Pitch:** *The fail-closed wire proxy and live flight recorder for AI agents — multi-provider failover, streaming PII/secret vault, atomic micro-unit budgets, MCP rug-pull pinning, red-team probes, and cassette replay behind one animated switchboard on `:8000`.*

## Verified Live Provider Matrix (`2026-12-25`, zero keys printed)
| Priority | Provider | Active Model(s) | Live Probe Result |
| --- | --- | --- | --- |
| 1 | `nvidia` | `nvidia/nemotron-3.5-lightning-30b-a3b`, `nvidia/nemotron-3.5-super-vl-120b-a12b` | `200 OK` (`999 ms`, `1689 ms`); old `meta/llama-3.3-70b-instruct` returned **`410 Gone`** (auto-remapped in `router.ts`) |
| 2 | `gemini` | `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.8-flash` | `200 OK` (`2.8s` in smoke test; transient timeout under 8s probe) |
| 3 | `groq` | `openai/gpt-oss-120b` | `200 OK` (`llama-3.3-70b-versatile` retired Aug 2026, auto-remapped) |
| 4 | `openrouter` | `openrouter/auto` | `200 OK` |

## Polyglot Architecture Decision (LLM Council B Consensus)
Use the right language per layer without premature rewrites:
- **TypeScript (Node 22/26, Fastify 5 + undici 7):** Data-plane `gateway` (`0.18 ms` p95 localhost, `6.36 ms` live Compose vs `999 ms` LLM TTFT), `control-plane`, `worker`, `mock-provider`, shared `packages/contracts`, and `packages/cli` (MCP pinning, `LoopDetector`, `ReversibleVault`, `replay`).
- **TSX / React 19 (Next.js 15 + Tailwind + Framer Motion):** Live Switchboard Observability UI driven by real SSE events (`EventSource('/api/stream')`), `RoutingTopologyCanvas`, `SpanWaterfallDrawer`, `RedactionDiffLab`, and `Cmd/Ctrl+K` palette.
- **Python 3.13 (FastAPI + LangGraph + psycopg):** `services/refund-agent` (3 modular subgraphs + Postgres `orders` persistence) AND `tools/redteam/kavrail_redteam.py` (`garak`/`agent-scan`-inspired adversarial probe runner).
- **Lua (Redis 7):** Atomic RPM + TTL `micro_inr`/`micro_usd` lease reserve/settle + `ZSET` expiry sweeper.
- **SQL (PostgreSQL 16 + pgvector):** Durable teams, hashed keys, spend ledger, traces, prompts, evals, orders, and team-scoped semantic cache.
- **Caddy 2:** Single-origin `:8000` reverse proxy (`flush_interval -1` on `/v1/*` and `/api/stream`).

*Rust/Go upgrade trigger (measured, not hyped):* Extract only the stateless edge proxy into Rust (`axum`) or Go only when benchmarks prove Node CPU-bound past **5,000+ concurrent SSE streams** or users demand a zero-Node single-binary CLI.

## v2.0 Build Wave (Executing Now)
1. **Live SSE Telemetry Bus (`gateway` -> Redis Pub/Sub `kavrail:live:events` -> `control-plane` `/api/stream` -> Caddy `flush_interval -1`).**
2. **Self-Healing `RedisLedger` (`ZSET` expiry sweeper + Postgres spend hydration on startup) & Prometheus `GET /metrics`.**
3. **Real `POST /api/demo/burst` (non-prod / explicit opt-in) & Live Red-Team Suite (`tools/redteam/kavrail_redteam.py`).**
4. **Cassette Replay CLI (`kavrail replay`)** for CI regression diffing (cost cap, schema validity, zero PII leaks).
5. **`PgOrderRepository` in `services/refund-agent`** (atomic `UPDATE ... WHERE refund_ref IS NULL` against Postgres `orders`).
6. **Animated Oscilloscope / Switchboard Admin UI (`framer-motion` only):** `RoutingTopologyCanvas`, spring KPI counters, `Cmd+K` palette, `layoutId` nav indicator, `/traces` waterfall drawer, `/guardrails` token diff + live probe, `/teams` key list/revoke & policy editor, `/prompts` create/version/eval launcher.
