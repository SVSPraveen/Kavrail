---
name: kavrail-integrate
description: Integrate any app, coding CLI, or LangGraph agent with Kavrail (https://github.com/SVSPraveen/Kavrail) without direct provider SDKs or leaked keys.
---
# Kavrail Integration Skill
1. Point OpenAI-compatible SDKs to `${KAVRAIL_GATEWAY_URL}/v1` with `Authorization: Bearer tm_live_<kid>_<secret>` and `model: "auto"`.
2. Propagate `X-Kavrail-Trace-Parent` (or `X-Tomato-Trace-Parent` when `COMPAT_PROFILE=tomato`) across multi-step agent turns so traces render as a single waterfall.
3. Never import `openai`/`anthropic`/`groq`/`google.genai` directly inside agents — route through Kavrail for failover, budgets, and PII redaction.
4. Exercise fallback resilience with `X-Kavrail-Chaos: fail-provider=<id>` before deploying.
