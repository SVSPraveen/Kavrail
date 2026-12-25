# Marketing Plan — Tomato AI Platform (`founder-marketing`)

## Positioning Statement (Recommended)
> For **Platform & AI engineering leads at regulated Indian SaaS/fintech/commerce teams (20–200 engineers)**, who face unpredictable USD-billed LLM spikes, single-provider outages, and DPDP Aadhaar/PAN leak blockers, **Tomato AI Platform** is the **self-hosted AI compliance & FinOps control plane** that isolates async traces off the hot path, enforces hard ₹ caps, and redacts Indian PII before upstream leaves your VPC — unlike **log-taxed SaaS gateways (Portkey), token-taxed routers (OpenRouter), or inline-DB OSS proxies (LiteLLM)**.

## Top 3 Channels (Zero-Budget Hackathon -> First 10 Design Partners)
1. **GitHub OSS + Reproducible Benchmarks (`₹0`):** Publish the 50-concurrent-stream SSE overhead benchmark script (`<50ms` p95), chaos failover demo GIF, and Verhoeff Aadhaar redaction tests. (What we're skipping: paid ads — zero proof/CAC budget yet.)
2. **Indian Founder/CTO Direct Outbound & Communities (`₹0`):** Share honest technical teardown posts (e.g., "Why inline Postgres logging breaks LLM proxies past 1M rows" + "Catching Aadhaar leaks in tool_call JSON args") in Indian engineering communities (Hasgeek/FOSS United/LinkedIn).
3. **AccioJob Hackathon Demo & Design-Partner Offer (`₹0`):** Convert judges, mentors, and peers running multi-provider agents into 3 free/₹25k shadow-audit pilots.

## First 10 Hooks (Answering `customer.json` Objections)
1. "A single LLM outage took support down for 3 hours. Watch our chaos header kill Groq mid-demo with zero failed requests."
2. "Regex redacting 12-digit numbers breaks every order ID. Here's why Aadhaar needs Verhoeff checksums before the provider call."
3. "Most LLM gateways hide your PII leak inside `tool_calls[].function.arguments`. We scanned there too."
4. "Logging LLM traces inline to Postgres slows your gateway past 1M rows. We moved tracing onto Redis Streams + DLQ."
5. "Why we measure ₹ spend in integer `micro_inr` inside Redis Lua instead of floating-point estimates."
6. "Paying 5.5%–8% on LLM credits? At ₹25L/mo spend, that router tax costs ₹1.4L–₹2.0L/mo."
7. "Our `founder-board` gave our first pitch a 4.0/10 and voted 2 PASS. Here's what we rebuilt before shipping."
8. "Try us on 10% shadow traffic for 7 days — zero hot-path risk, real leak & ₹ waste report."
9. "Can a LangGraph refund agent survive malformed JSON and >₹2,000 escalations without looping forever?"
10. "50 concurrent SSE streams. Real script, real p95 overhead, zero fake benchmark slides."

## 30-Day Launch Metrics to Watch Weekly
- **GitHub Stars / Clones / Compose boots** (target: 50+ repo visits, 10+ external runs)
- **Shadow Audit discovery calls booked** (target: 10 calls; <2 means positioning failed)
- **Paid/LOI pilots signed** (target: 3 pilots; 0 after 15 calls triggers offer/pricing pivot)
