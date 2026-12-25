# Code Standards — Tomato AI Platform

## Universal Rules (Both TypeScript & Python)
- **Minimal, surgical changes**: Touch only files required for the active milestone. Do not refactor unrelated working code.
- **Explicit boundary validation**: Validate every external HTTP payload, env var, LLM response, and tool argument at the boundary (`zod` in TS, `pydantic` v2 in Python).
- **Zero secrets in code or logs**: Never log `api_key`, `Authorization`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, raw user PII, or unredacted request/response bodies when PII redaction is active.
- **Fail clearly**: Return structured OpenAI-compatible errors on `/v1/*` (`{"error": {"message": "...", "type": "...", "code": "..."}}`). Never swallow exceptions silently.
- **Timeouts everywhere**: Every outbound HTTP call (`undici` / `httpx`) carries explicit connect + total/TTFT timeouts and abort signals.
- **Deterministic money math**: Store ₹ (INR) costs as integer **micro-rupees** (`BIGINT` — `1 INR = 1_000_000 micro_inr`) or `NUMERIC(18, 6)` in Postgres, NEVER JS floating-point accumulation across invoices. Convert to decimal ₹ only at the API/UI presentation edge.
- **Comments explain *why*, never *what***. Any deliberate shortcut with a known limit gets `shortcut: <limit>, <when to upgrade>`.

## TypeScript (`services/gateway`, `services/control-plane`, `services/trace-worker`, `apps/admin-ui`)
- Node 22+ / pnpm workspaces, strict `tsconfig.json` (`"strict": true`, `"noUncheckedIndexedAccess": true`).
- HTTP stack: `fastify` + `undici` (native streaming `BodyReadable`, keep-alive Agent pools). No Express, no axios on the hot path.
- DB stack: `pg` (`Pool` with explicit `max`, `idleTimeoutMillis`, `connectionTimeoutMillis`) + parameterized SQL (`$1, $2`). No heavy ORM on the gateway hot path.
- Redis stack: `ioredis` with Lua scripts loaded once via `defineCommand` / `SCRIPT LOAD`.
- Validation: `zod`. Testing: `vitest`.
- Error codes:
  - Missing/invalid key: `401`
  - Blocked topic / invalid schema request: `400` / `403` (use `400` with `code: "policy_violation"` or `403` clearly documented and consistent)
  - Rate limit (RPM) or ₹ budget exceeded: `429` with `Retry-After` header and clear `code` (`"rate_limit_exceeded"` or `"budget_exceeded"`)
  - All providers failed / open circuit: `503` (never hang indefinitely)

## Python (`services/eval-runner`, `services/refund-agent`)
- Python 3.13, strict type hints, `pydantic>=2.7`, `httpx` (async, explicit timeout), `fastapi` + `uvicorn` for agent HTTP API.
- **LangGraph Subgraph Rule**: Never dump an entire workflow into one flat mega-graph. Split domain stages into focused, independently testable **subgraphs** (each with its own typed `TypedDict` state + narrow I/O contract) composed by a thin **parent supervisor graph** with bounded loop counters (`max_iterations` / `max_repairs` preventing infinite loops!).
- **Agent Isolation Rule**: `services/refund-agent` MUST import NO provider SDK (`openai`, `anthropic`, `google-genai`, `groq` banned from agent code — talk only to `TOMATO_GATEWAY_URL/v1/chat/completions` via `httpx`!).
- Testing: `pytest` + `pytest-asyncio`.

## Naming & File Layout
- kebab-case filenames in TS (`circuit-breaker.ts`, `pii-redactor.ts`), snake_case in Python (`order_policy_subgraph.py`).
- Co-locate unit tests or place under `<service>/tests/*.test.ts` / `test_*.py`.
- All SQL migrations live in sequential files under `infra/migrations/001_*.sql`, `002_*.sql`, idempotent (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`).
