# Open-Source 10k-Star Pivot — Founder Board & LLM Council Synthesis (`2026-12-25`)

> **Honest Base Rate:** Odds of ANY new OSS repo hitting **10,000 GitHub stars in 2–4 months** are **< 2%**. Most repos stall under 50 stars; strong tools plateau near 1,000. Reaching 10k requires an instant visual "oh shit" moment on Hacker News / X / Trendshift plus near-zero setup friction.

## Why Generic Gateways / Linters / VCRs Fail the 10k-Star Bar
Verified 2026 GitHub stars & saturation:
- **Gateways are owned:** `BerriAI/litellm` (`~65.8k`), `maximhq/bifrost` (`~10.5k`), `Helicone/helicone` (`~6.3k`). Newer policy proxies stall under 250 stars (`trylonai/gateway ~182`, `gh-aw-firewall ~178`, `AegisGate ~77`).
- **Observability & evals are owned:** `langfuse/langfuse` (`~39k`), `promptfoo/promptfoo` (`~28.8k`).
- **PII frameworks are owned:** `data-privacy-stack/presidio` (`~12.5k`).
- **Static MCP scanners & mock VCRs are crowded/low-velocity:** `antgroup/MCPScan` (`~227`), `dwmkerr/mock-llm` (`~14`), `invariantlabs-ai/mcp-scan`, `cisco-ai-defense/mcp-scanner`.

## Independent 4-Panel Convergence (Zero Shared Context)
1. **Founder Board (`Offers / Monopoly / Product`):**
   - `A` (full `fusebox` proxy + Enterprise Mode): `6/10` — de-bloat!
   - `B` (`flightrec` VCR CI): `4.5/10` — kill (CI chores don't trend).
   - `C` (`shadowlint` scanner + badge): `5.5/10` — launch stunt only, not a 10k repo.
   - **`D` (local coding-agent & MCP seatbelt): `8/10` — BUILD.**
2. **LLM Council Panelist 1 (OSS Growth):** Ranked **`D > A > C > B`**. Fatal trap = proxy/cert friction + false-positive kills -> default to **watch-only (`warn`) mode** before opt-in hard-kill.
3. **LLM Council Panelist 2 (Red-Team Security):** Rejected naive `base_url` regex proxies as "regex theater." Demanded **MCP `stdio` JSON-RPC shim + `tools/list` SHA-256 rug-pull pinning + `>=256B` overlap SSE redaction (URL/base64/JSON-escape decoding) + canonical `(tool, normalized_args, error_class)` rolling cycle detection (`A->B->A`) + canary-leak self-test**.
4. **LLM Council Panelist 3 (Pragmatic Builder — Solo + 30B–120B Models):** Strongly recommended **2 separate repos** (pure TS/Node CLI with zero Docker/DB/hackathon jargon in Repo 1; Repo 2 `tomato-ai-platform` consumes its core package for AccioJob M1–M8 + G1–G3!).

## Naming Check (Avoid Collisions!)
- `agent-killswitch` (`@twzrd1111/agent-killswitch`) and `KILLSWITCH.md` already exist!
- Working codename options (check `npm view <name>` + GitHub before creating the repo): **`tripwire`**, **`airlock`**, **`blindfold`**, **`leash`**.

## The Winning OSS Wedge — Coding-Agent & MCP Local Seatbelt
- **One-line README:** *"The local seatbelt for coding agents and MCP: swap secrets out, pin MCP tools, kill infinite loops, and cap spend before a single byte leaves localhost."*
- **30-second viral "aha" (`npx <pkg> demo`):** Runs a local rogue mock agent reading `.env`, encountering a mutated MCP tool description, and retrying a broken tool in an `A->B->A` loop. Live terminal prints:
  - `SECRET SWAPPED` (`sk-proj-... -> <TW_SEC_a1b2c3>` before leaving localhost!)
  - `MCP RUG-PULL BLOCKED` (`tools/list` SHA-256 mismatch!)
  - `LOOP KILLED` (`A->B->A` canonical hash cycle!)
  - `CAP HIT: $2.00` (integer micro-dollar/micro-INR lease cap)
  - Tweetable ASCII/terminal crash receipt!
- **Real anti-exfil rule for reversible secret vault:** NEVER blindly re-inject real secrets into arbitrary shell/curl arguments — only into explicitly allowlisted local env/tool sinks.
- **Launch artifact beyond README:** Publish an honest empirical audit (*"We ran `<pkg>` across 50 popular open-source MCP servers & `.claude/` setups — here's how many leaked secrets or mutated tool schemas."*).

## Recommended 2-Repo Split
- **Repo 1 (`<pkg>` — Global OSS flagship, pure TS/Node 22, zero Docker/DB):**
  - Core primitives: reversible HMAC secret/PII vault (`>=256B` overlap SSE + URL/base64/JSON-escape decoder + Verhoeff Aadhaar/PAN/Luhn/JWT/key prefixes), MCP `stdio` JSON-RPC shim + `tools/list` SHA-256 pinning, canonical `(tool, jitter_stripped_args, error_class)` rolling cycle detector, integer micro-unit session/daily cap, loopback `BASE_URL` proxy (`warn` default / `enforce` opt-in), `npx <pkg> demo` + shareable receipt + canary-leak self-test.
- **Repo 2 (`Acciojobs` / Tomato AI Platform — AccioJob Hackathon submission):**
  - Consumes Repo 1's pure core primitives (redactor, loop detector, micro-ledger, chunk-safe SSE framer) and adds the multi-team platform required by M1–M8 + G1–G3 (Caddy `:8000`, Redis Lua, Postgres+pgvector, `/api/eval/*`, prompt registry, eval runner, shadow traffic, LangGraph refund agent, Admin UI).

## Week-1 Launch Cut (Keep Tiny, Auditable & Bug-Free!)
1. **Must ship v1.0:** `demo` command + crash receipt, loopback OpenAI/Anthropic `BASE_URL` proxy (`warn` default / `enforce` opt-in), `>=256B` overlap secret/PII scrubber (with reversible vault restricted to allowlisted sinks + canary self-test), MCP `stdio` shim with `tools/list` SHA-256 pinning, canonical `A->B->A` loop detector, integer micro-USD / micro-INR session cap, JSONL local audit log, 10-second GIF in `README.md`.
2. **Defer to v1.1+ (after real stars/users):** Local-CA HTTPS MITM, VCR cassettes/replay, GUI web dashboard, multi-team Docker control plane, enterprise SSO.
