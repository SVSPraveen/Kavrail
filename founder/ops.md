# Operations & Risk Register — Tomato AI Platform (`founder-ops`)

## Daily / Runtime Cycle (Day-1 Self-Hosted & Managed VPC)
1. Edge `caddy:8000` health-checks `/healthz` across `gateway`, `control-plane`, and `refund-agent` (visible).
2. Gateway serves `/v1/chat/completions` hot path with circuit breakers auto-recovering upstream blips (visible).
3. Redis Streams `tomato:traces` drained by `worker` (`XREADGROUP` + `XAUTOCLAIM` -> Postgres; poison events -> DLQ).
4. Automated alert review: DLQ depth `> 0`, p95 gateway overhead `> 50ms`, Redis memory `> 75%`, repeated breaker opens.
5. Daily Postgres backup (`pg_dump` / managed snapshot) + trace retention pruning (e.g., 30-day hot traces).
6. Weekly eval run: prompt `v1` vs `v2` regression check before promoting live version.

## Smallest Stack & Cost (Hackathon = ₹0 local)
- Local dev: Docker Desktop (8 always-on containers, ~2.0 GB `mem_limit`), Node 22/26, pnpm 12, Python 3.13, Git + GitHub Free public repo.
- Real LLM provider APIs: bring-your-own free/low-cost keys (Groq, Gemini AI Studio free tier, OpenRouter free models, or OpenAI).
- Production staging (est.): single 4 vCPU / 8 GB cloud VM + managed Postgres backup (~₹3,000–₹8,000/mo initially; confirm live cloud pricing).

## India Compliance & Licences Checklist (Confirm With CA / Counsel — Not Legal Advice)
- [ ] Business entity registration (LLP / Pvt Ltd) before invoicing commercial clients
- [ ] GST registration (18% GST on domestic B2B SaaS/services; LUT if exporting)
- [ ] DPDP Act 2023 Data Processing Agreement (DPA) & Privacy Policy template
- [ ] Apache-2.0 `LICENSE` + third-party dependency audit (`pnpm audit`, `pip-audit`)

## Risk Register (Top 10)
| # | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| 1 | Upstream provider 429/5xx outage | High | High | Circuit breaker + automatic multi-provider fallback (`M2`) |
| 2 | PII escapes into logs/upstream/tool args | Med | Critical | Fail-closed redaction pre-upstream, tool args, SSE window, traces (`M5`) |
| 3 | Redis restart resets RPM/spend counters | Med | High | Write-through Postgres `spend_ledger` + periodic sync |
| 4 | Budget leak on aborted SSE stream | Med | High | `request_id`-keyed TTL lease + idempotent settle Lua (`L-011`) |
| 5 | Trace DB bloat slows hot path | High (w/o queue) | High | Redis Streams async pipeline + retention prune (`M7`) |
| 6 | Poison trace message halts worker | Low | High | `XAUTOCLAIM` retry cap (5) -> `tomato:traces:dlq` |
| 7 | Windows 16 GB Docker OOM during dev | Med | Med | 8 lean containers (~2 GB `mem_limit`), `mock-provider` under `profiles: [test]` |
| 8 | Eval hooks accidentally exposed in prod | Low | Critical | Startup guard refuses `NODE_ENV=production` + `ENABLE_EVAL_HOOKS=true` |
| 9 | LangGraph agent infinite loop drains ₹ | Med | High | Explicit bounded counters + `recursion_limit=20` (`L-008`) |
| 10 | Competitor copies features fast | High | Med | Focus on DPDP audit packs + shadow-first zero-risk rollout |
