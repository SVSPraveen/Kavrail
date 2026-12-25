# Founder Board Summary — Tomato AI Platform

- **Vote:** **2 PASS, 1 FUND IF** (Offers: 4/10 PASS · Monopoly: 3/10 PASS · Product: 5/10 FUND IF)
- **Average score:** **4.0 / 10** (honest verdict — NOT a green light to sell a generic ₹49k LiteLLM clone!)

> Note: These memos apply three published frameworks (Offers, Monopoly, Product) via isolated zero-context subagents; they do not represent real people or endorsements.

## Risks raised by more than one member
1. **No moat / commodity trap (Offers + Monopoly):** Generic routing + regex PII + ₹49k flat pricing anchors buyers at ₹0 against Apache-2.0 Maxim Bifrost and MIT LiteLLM. Incumbents copy simple features in a sprint.
2. **Zero proof & trust gap (Offers + Product + Monopoly):** Putting a brand-new multi-service proxy in front of live production traffic feels like trading one outage risk for another — especially with no shadow-first migration proof or risk reversal.
3. **Scope sprawl & brittle seams (Product + Monopoly):** Eight features across TS/Fastify + Next.js + Python/LangGraph + Redis + Postgres/pgvector + Caddy built on smaller local coder models create real failure seams (SSE vs JSON repair, cache hits during streaming, DLQ drops, config drift).

## Merged Conditions Checklist (for commercial viability AND hackathon excellence)
- [ ] **Hackathon scope stays complete (M1–M8 + G1–G3 mandatory for judging)**, while **visual/engineering polish concentrates first on the core triangle** (resilient SSE gateway, fail-closed PII redaction, async trace pipeline) so nothing breaks at the seams.
- [ ] **Nail minute 1–5:** Single `docker compose up` command -> immediate live PII redaction proof, chaos failover proof, and Refund Agent trace waterfall visible at `http://localhost:8000`.
- [ ] **Resolve every SSE seam explicitly:** Streaming cache hit replay, streaming + `json_schema` repair buffering contract, chaos header request-isolation (never trip shared breaker), and upstream PII redaction before outbound/logs.
- [ ] **Verify invisible craft externally:** Real 50-concurrent-stream load test (`scripts/loadtest/`) proving `<50ms` p95 gateway overhead + DLQ recovery test + cross-team cache isolation test.
- [ ] **Commercial pivot (post-hackathon):** Reframe away from "cheap ₹49k/mo generic gateway" toward **DPDP-compliant AI Control Plane for Regulated Indian Fintech/Health/Commerce** (higher ACV ~₹1,25,000/mo stacked with a **7-day Shadow PII-Leak & Bill-Shock Audit**, done-for-you VPC rollout, and verifiable compliance audit pack) — validated with **3+ real design partners** before writing enterprise billing code.

## The Strongest Version of This Business
Do NOT pitch "a cheaper self-hosted LiteLLM." The strongest version is **"the DPDP-compliant AI flight-recorder and spend firewall for regulated Indian engineering teams"** — zero-risk onboarding via shadow mode (proves ₹ savings and catches live Aadhaar/PAN/phone leaks in 7 days *before* taking production hot-path risk), then cutting over one team at a time behind verified sub-50ms p95 latency and immutable compliance audit trails. The hackathon prototype proves every layer of that engine live.
