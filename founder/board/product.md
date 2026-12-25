# Product lens
Score: 5/10 | Vote: FUND IF

## What is strong
- Invisible craft is right: Redis Streams plus a DLQ keep Postgres writes off the hot path, fixing a real gateway failure mode.
- Fail-closed PII redaction (Verhoeff-checked Aadhaar, PAN) respects Indian compliance instead of regex theater.
- Single-origin routing (`:8000`) with an OpenAI-compatible surface hides multi-service plumbing.

## What would kill it (the top 3, most dangerous first)
1. **No focus.** Eight products jammed into one brief: gateway, budgets, prompt registry, LangGraph evals, semantic cache, JSON repair, shadow tee, refund agent. In the Product lens, unfocused breadth destroys quality.
2. **Brittle seams.** TS/Fastify, Next.js, Python 3.13/LangGraph, Redis Lua/Streams, Postgres/pgvector, and Caddy/Nginx built by a small team on free-tier 30B–120B coder models. Seams break: config drift, broken SSE under repair retries, silent DLQ loss, painful setup.
3. **Architecture-first.** The brief leads with topology and rubric IDs (M1–M8), never the buyer's first five minutes. If swapping `base_url` means babysitting a sprawl of services, users leave.

## The questions I would ask the founder
- What is the one-sentence pitch without mentioning Fastify, LangGraph, or pgvector?
- What gets cut tomorrow so the core is undeniably great?
- What is the exact command and payoff in a skeptical engineer's first five minutes?
- Where do JSON repair, semantic caching, and redaction break SSE streaming?

## If FUND IF: the conditions
1. Cut to one core: resilient gateway, fail-closed PII redaction, async traces. Defer evals, shadow tee, and semantic cache.
2. Nail minute one to five: one-command boot, live PII block, visible failover.
3. Verify invisible craft: 50 concurrent SSE streams through chaos failover and DLQ recovery—zero leaks, sub-50ms p95 overhead.
