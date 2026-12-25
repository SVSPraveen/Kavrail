# /bughunter — Defensive Security & Bug-Hunting Audit Workflow (VS Code Cline)
> Self-contained workspace-safe adaptation of `/bughunter` (OWASP + LLM/Agent/Next.js/Node.js/Python/API triage). Runs at the end of EVERY milestone inside `Acciojobs/` WITHOUT touching files outside the workspace.

## Hard Scope Guardrails
- Audit ONLY code inside this workspace (`Acciojobs/`). NEVER probe external domains or third-party URLs.
- Follow the workspace safety rules: do NOT delete files/folders or run destructive commands without explicit user approval.
- For runtime crashes / failing tests / logic errors, use `/recover` + TDD first. Use `/bughunter` specifically for **security flaws, leaks, auth/tenant bypasses, and silent bug classes**.

## Step 1 — Map Source -> Sink on Modified Files
Inspect `git status` / `git diff` (or the active milestone's files) and list every untrusted input entering the service:
- HTTP bodies, headers (`Authorization`, `X-Tomato-Chaos`, `X-Forwarded-For`, `X-Team-Id`), query params, path params
- LLM outputs (`content`, `tool_calls[].function.arguments`, SSE chunks, JSON repair responses)
- MCP/tool inputs & outputs (mock `orders` DB, agent state)
- Env vars, Redis Streams payloads, Postgres rows, prompt templates (`{{variable}}`)

## Step 2 — Run Targeted Vulnerability Checks (Match Stack)

### A. API, Gateway & Node.js / Fastify (`services/gateway`, `control-plane`, `worker`, `mock-provider`)
- **Auth & Crypto:** API keys stored ONLY as `HMAC-SHA256(API_KEY_PEPPER, rawKey)` (never raw or unpeppered SHA-256), compared via `crypto.timingSafeEqual`. No key/header logged by Fastify/pino.
- **Tenant / IDOR Isolation:** EVERY Postgres query, Redis key, and `pgvector` semantic-cache query filters strictly by authenticated `team_id` (NEVER trusting spoofed `X-Team-Id` headers).
- **Eval / Chaos Hook Gating:** `/api/eval/*` strictly gated by `ENABLE_EVAL_HOOKS=true` and refuses startup if `NODE_ENV=production` without `ALLOW_PROD_EVAL_HOOKS=true`. `X-Tomato-Chaos` gated and excluded from shared global circuit-breaker counters.
- **SSRF & Outbound Calls:** Provider base URLs resolved ONLY from allowlisted `config/providers.json` (never user-supplied URLs!). Every `undici` call has explicit timeout + `.dump()` / `.destroy()` on error/abort.
- **Race Conditions & Money Bugs:** Budget + RPM reserved atomically inside ONE Redis Lua lease (`request_id` TTL), settled idempotently via `settled:<request_id>`, integer `micro_inr` (`BigInt` / safe int — zero floats).
- **DoS / Memory:** Body size limits enforced, ring buffers capped (e.g., 50), Redis Streams capped (`MAXLEN ~`), shadow tee bounded semaphore (drop-on-full, zero retries), SSE client disconnect aborts upstream.
- **Injection:** Parameterized SQL (`$1, $2`) only. Zero `eval`, `new Function`, string-concatenated SQL, or shell interpolation (`child_process.exec` banned).

### B. AI / LLM, PII & RAG / Semantic Cache (`gateway`, `worker`, `refund-agent`)
- **Multi-Surface PII Leakage:** Redaction (phone, email, Verhoeff Aadhaar, PAN, secrets) runs **BEFORE** upstream LLM call, **BEFORE** embedding, **BEFORE** shadow tee, **BEFORE** Redis Streams `XADD`, and **BEFORE** logs/errors — covering `content`, `tool_calls[].function.arguments`, tool outputs, and chunk-split SSE deltas.
- **Cache Poisoning:** Semantic cache scoped by `(team_id, model_scope, prompt_version, schema_hash, tool_sig)` and bypassed for `tools`, `temperature > 0.3`, or `X-Tomato-Cache: bypass`.
- **Prompt Injection & Unbounded Agent Loops:** `refund-agent` validates all tool args with Pydantic, checks refund ownership/amount caps (`> ₹2,000` escalates), enforces monotonic loop counters + `recursion_limit`, and imports **zero** direct provider SDKs.

### C. Next.js / Admin UI (`apps/admin-ui`)
- **XSS / DOM:** Zero `dangerouslySetInnerHTML`, unsanitized `innerHTML`, or `javascript:` URLs when rendering traces, prompts, or LLM outputs.
- **Caddy Route Collision:** ZERO route handlers under `apps/admin-ui/src/app/api/*` (`control-plane` owns `/api/*`).
- **Secrets & Exposure:** Zero server secrets inside `NEXT_PUBLIC_*` env vars or client components.
- **CSRF / Cookies:** Explicit `SameSite`, safe headers, no blind CORS `*` on authenticated admin endpoints.

### D. Supply Chain & Secrets Hygiene
- Check `.env` is ignored by git; scan modified files for `sk-`, `ghp_`, `AKIA`, `postgres://` passwords, real phone/Aadhaar/PAN patterns, or unpinned risky dependencies.

## Step 3 — Triage, Fix & Prove (Zero False Positives!)
For every finding:
1. Verify a **concrete attack path** or bug trigger in actual code (`file:line`) — skip speculative fluff.
2. Assign severity: `[P0]` critical leak/bypass/RCE/cross-tenant · `[P1]` defect/budget bypass/hang/injection · `[P2]` hardening · `[P3]` nit.
3. For every **`[P0]` and `[P1]`**:
   - Write a **failing regression test first** (`RED`) reproducing the vulnerability/bug.
   - Apply the **smallest complete secure fix** (`GREEN`).
   - Re-run the full relevant test suite (`vitest run` / `pytest` / `tsc --noEmit`).
4. **Self-learning step:** Append every fixed `[P0]`/`[P1]` root cause + prevention rule to `docs/context/review.md` (`L-XXX`).
5. Update `docs/context/memory.md` and report: severity, `file:line`, attack path, fix applied, and exact test command exit status.
