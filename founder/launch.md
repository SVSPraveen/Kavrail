# Launch Plan — Tomato AI Platform (`founder-launch`)

## Step 1: Cheapest Real Test Before Spending Commercial Cash
- **Hackathon Validation (Immediate):** Complete Milestones 1–7, push public GitHub repo (created after brief unlock), run `scripts/smoke.mjs` + `scripts/loadtest/sse-overhead.mjs` (50 streams, `<50ms` p95), record a 3-minute live demo (chaos failover + Aadhaar redaction + Refund Agent trace waterfall).
- **Commercial Pre-Build Test (Post-Hackathon):** Run 10 discovery calls with Indian SaaS/fintech Eng Leads pitching the **₹25,000 7-day Shadow AI Firewall Audit** before building enterprise SSO/SCIM billing.
  - **Pass line:** >=2 paid audits or 3 signed LOIs within 30 days.
  - **Pivot trigger:** 0 conversions after 15 calls -> revisit problem urgency / pricing (`founder-offer` + `founder-pricing`).

## Step 2: Milestone Countdown (Hackathon Execution Order)
1. **Critical Path — M1:** Scaffold monorepo, `packages/contracts`, Caddy, migrations, Compose, `mock-provider`.
2. **Critical Path — M2:** Gateway data plane (`SSE`, `tools`, `routing`, `fallback`, `breaker`, `chaos`).
3. **Critical Path — M3:** Redis Lua RPM/lease budgets + `worker` async trace consumer + DLQ.
4. **Critical Path — M4:** PII redaction (all surfaces), blocked topics, JSON repair (1 retry), pgvector semantic cache.
5. **M5:** Control plane, `/api/eval/*`, prompt registry, eval-runner, shadow traffic tee.
6. **M6:** Python LangGraph `refund-agent` (supervisor + 3 subgraphs + mock orders DB).
7. **M7:** Next.js Admin UI + `/hallmark-audit` + `/imprint` + smoke test + 50-stream load test + `README.md`.
8. **Final Gate (Antigravity):** `/bughunter` + `/ponytail-audit` + secret scan + public GitHub push.

## Step 3: Demo / Launch-Day Run Sheet (3-Minute Live Proof)
1. Show `docker compose up -d` healthy services on `:8000`.
2. Run `POST /v1/chat/completions` with Aadhaar (`Verhoeff` valid) + phone + PAN -> prove upstream capture shows `[REDACTED_*]`.
3. Send `X-Tomato-Chaos: fail-provider=<primary>` -> prove HTTP 200 succeeds via fallback AND next request without header still uses `<primary>`.
4. Trigger Refund Agent (`M8`) refund request -> show live parent/child trace waterfall on `/traces`.
5. Show Prompt `v1` vs `v2` eval matrix -> click zero-deploy **Promote**.
6. Display real `scripts/loadtest/sse-overhead.mjs` output table in `README.md`.

## Step 4: First 30 Days Post-Hackathon Review (Days 7, 14, 30)
- Track: external Docker Compose runs, GitHub issues/feedback, shadow-audit calls booked, paid/LOI pilots vs pass line.
- Run `/founder-consumer --quick` with real call notes replacing synthetic assumptions.
