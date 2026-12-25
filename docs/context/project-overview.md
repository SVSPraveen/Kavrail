# Kavrail — Project Overview (`COMPAT_PROFILE=tomato`)

## Problem
Originating from the Tomato AI Platform hackathon brief, 40 product teams calling 5 LLM providers directly face:
- **Unpredictable bills**: No per-team INR (₹) budgets, token accounting, or RPM caps.
- **Single-provider outages**: One outage took customer support down for 3 hours.
- **Prompt blindness**: Nobody knows which prompt version is live or whether v2 outperforms v1.
- **PII leakage**: Customer phone numbers, emails, Aadhaar, and PAN numbers leak into upstream payloads and logs.

## Solution
A self-hosted, multi-service OpenAI-compatible LLM gateway and control plane proving itself with a live LangGraph refund-resolution agent.

## Exact Public Contract (Single Origin `:8000` via Caddy edge proxy)
- `POST /v1/chat/completions` — OpenAI-compatible chat completions (`stream: true` SSE and `tools` supported). Auth via `Authorization: Bearer <api_key>`.
- **Unknown model routing**: Sending `"model": "auto"` (or any model name unknown to the gateway) routes via the team's active routing policy (`cheapest`, `fastest`, `best_quality`).
- **Chaos hook**: Header `X-Tomato-Chaos: fail-provider=<name>` treats `<name>` as failing for that request so fallback routing is exercised deterministically. Requests MUST still succeed via healthy fallback providers.
- **Env-gated Eval Hooks** (`ENABLE_EVAL_HOOKS=true`):
  - `POST /api/eval/team` — optional JSON body `{"rpm", "budget_inr", "blocked_topics"}`. Creates a team + 1 API key, returns `{"api_key": "..."}` (and optional team metadata).
  - `GET /api/eval/providers` — returns `{"providers": ["<name>", ...]}` matching every valid `fail-provider=<name>` value accepted by `X-Tomato-Chaos`.
- `GET /healthz` & `GET /metrics` — service readiness + Prometheus-friendly/JSON observability counters (cache hit rate, p50/p95 overhead, error rates, circuit-breaker states).

## Mandatory Requirements Checklist
- **M1 Gateway**: Chat completions with SSE streaming & tool calls across >=2 real LLM providers (plus deterministic CI mock-provider adapter) behind one OpenAI-compatible API; per-team API keys (hashed at rest with SHA-256).
- **M2 Routing & Resilience**: Per-route policy (`cheapest`, `fastest`, `best_quality`). Auto fallback on 429, 5xx, timeouts, and chaos header with bounded retries, exponential jittered backoff, and per-provider circuit breaker (`closed` -> `open` -> `half_open`).
- **M3 Budgets & Rate Limits**: Per-team token + ₹ budgets (hard enforcement, exact provider token reconciliation), per-key RPM caps via atomic Redis Lua, clear HTTP `429` JSON errors with `Retry-After` and error type.
- **M4 Semantic Cache**: Embedding-based cache using Postgres `pgvector` (isolated by `WHERE team_id = $1`), configurable similarity threshold & TTL, hit-rate metric. Never caches PII-flagged/blocked/non-deterministic (`tools` or `temperature > 0.3` unless forced) unsafe responses blindly.
- **M5 Guardrails**: Fail-closed PII redaction (Indian mobile/phone, email, Aadhaar with Verhoeff checksum, PAN) **before** calling upstream provider AND before writing logs/traces. Blocked-topics policy (400/403 clear refusal). JSON-schema output validation (`response_format.json_schema`) with **1 automatic repair retry**.
- **M6 Prompt Registry & Evals**: Versioned prompts with `{{variable}}` interpolation, versioned eval datasets, background eval runs comparing prompt `v1` vs `v2` across 2 models on accuracy, latency, and ₹ cost. Zero-deploy **Promote** flipping live pointer via Postgres + Redis pub/sub invalidation.
- **M7 Observability**: Async trace per request (route, model, provider, tokens, ₹ cost, latency, gateway overhead ms, cache hit, fallback chain, PII redacted count, prompt version, parent trace ID). Admin dashboard with p50/p95 latency, error rate, cache hit rate, and spend by team (₹).
- **M8 Reference Agent**: Tomato refund-resolution agent (LangGraph supervisor + 3 subgraphs + bounded loops) with real tool calls against a mock `orders` DB, calling **ONLY** the Tomato gateway, with full nested traces visible in the dashboard.

## Good-to-Have Checklist
- **G1 Admin UI**: Full management UI for teams, keys, budgets, routing policies, guardrails, prompts, evals, traces, and live agent sandbox.
- **G2 Load Test**: 50 concurrent SSE streams; gateway overhead p95 **< 50 ms** (provider time excluded). Real benchmark numbers recorded in `README.md`.
- **G3 Shadow Traffic**: Async fire-and-forget shadow mirror to a candidate model (configurable % sample rate, never blocks or breaks primary response) + comparison report (latency delta, ₹ delta, JSON-validity/length divergence).

## Repository Hygiene
- Public GitHub repository created after the hackathon brief unlocked.
- Zero committed `.env` files, API keys, or real customer PII. Always provide `.env.example`.
