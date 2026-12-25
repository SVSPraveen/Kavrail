# Tomato AI Platform — Board Brief

## Problem Statement
Tomato has 40 product teams calling 5 LLM providers directly.
1. Bills are unpredictable (no per-team ₹ budgets or rate limits).
2. A single provider outage took customer support down for 3 hours (no fallback/circuit breaker).
3. Nobody knows which prompt version is live or whether v2 beats v1 on accuracy, latency, and cost.
4. Customer phone numbers, emails, Aadhaar, and PAN numbers leak into provider payloads and logs.

## Proposed Product
A self-hosted, multi-service LLM gateway and control plane:
- **Gateway (data plane, TS/Fastify + undici):** OpenAI-compatible `POST /v1/chat/completions` (SSE streaming + tool calls), chaos header `X-Tomato-Chaos: fail-provider=<name>`, routing policies (`cheapest`, `fastest`, `best_quality`), retries/backoff/circuit breaker, per-key RPM + per-team token/₹ budgets (Redis Lua), per-team semantic cache (pgvector), fail-closed PII redaction (phone, email, Aadhaar w/ Verhoeff, PAN) before upstream & logs, blocked-topics policy, JSON-schema output validation with 1 automatic repair retry, async shadow traffic tee.
- **Control plane (TS/Fastify) + Admin UI (Next.js/Tailwind):** Teams, API keys, budgets, routing policies, prompt registry (versioned + variables + zero-deploy promote), eval triggers, trace/metrics dashboards (p50/p95, error rate, cache hit rate, spend by team in ₹).
- **Async trace pipeline (Redis Streams -> trace-worker -> Postgres):** Hot path never blocks on DB writes; DLQ for poison events.
- **Eval runner (Python 3.13 + LangGraph):** Compares prompt v1 vs v2 across 2 models on accuracy, latency, and ₹ cost using versioned datasets; zero-deploy promotion.
- **Reference app (Python 3.13 + FastAPI + LangGraph):** Refund-resolution agent composed as a parent supervisor graph wiring 3 subgraphs (`intake`, `order_policy`, `resolution`) with bounded loops and mock orders DB — calling ONLY the gateway.
- **Single-origin edge proxy (Caddy/Nginx on :8000):** Routes `/v1/*` to gateway, `/api/*` to control plane (including env-gated `/api/eval/team` and `/api/eval/providers`), `/` to Admin UI.

## Target Customer & Business Hypothesis
- Primary buyer (commercialization hypothesis): VP Engineering / Head of Platform AI at Indian SaaS, fintech, food-tech, and commerce firms with 10–100 product engineers running multi-provider LLM workloads in production.
- Hackathon judge criteria (immediate win condition): Exact contract compliance (M1–M8 + G1–G3), sub-50ms p95 gateway overhead at 50 concurrent SSE streams, zero PII leakage, verifiable live refund agent traces, clean public repo.
- Pricing hypothesis: Open-source Apache-2.0 core (₹0) + Enterprise Managed/VPC tier at ₹49,000/month flat (0% token markup, unlimited logs inside customer VPC). Note: ₹49k/mo is an untested hypothesis (~$528/mo at ₹92.8/$1).

## Known Market Facts (public sources, 2026)
- LiteLLM: free MIT self-hosted core; Enterprise ~$30,000/yr (~₹2.78L/yr? Wait — correction: $30,000 × ₹92.8 = ₹27.84 lakh/yr, ~₹2.32 lakh/mo!). Users complain of Postgres log bloat past 1M rows slowing hot path, memory leaks, upgrade regressions.
- Portkey: OSS proxy core + metered managed plans + Enterprise custom; complaints of aggressive log-volume pricing, gated rate limits/semantic cache, and platform churn after acquisition alignment.
- OpenRouter: 0% token markup, 5.5% (standard) / 8% (business) credit fee, 5% BYOK fee above 1M req/mo; complaints of sub-provider lottery, quantization surprises, peak timeouts.
- Cloudflare AI Gateway: core analytics/cache/rate-limit free; 5% fee on unified billing credits; tied to Cloudflare edge/Workers ecosystem.
- Helicone: free 10k req/mo, $79/mo Pro, $799/mo Team; acquired by Mintlify and moved to maintenance mode.
- Maxim Bifrost: Go OSS Apache 2.0; Enterprise custom for RBAC/Vault/SSO/audit logs.
- Kong AI Gateway: OSS core; Konnect control planes from ~$200/mo + compute; advanced AI plugins gated to upper tiers.

## Constraints
- Hackathon deadline pressure + small team + zero paid API/infra budget during build.
- Built primarily via VS Code Cline using free-tier 30B–120B coder models under strict prompt specs and automated test suites.
- Commercial revenue, CAC, churn, and willingness-to-pay have NOT yet been measured with real buyers.
