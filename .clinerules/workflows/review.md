# /review — Multi-Layer Quality Audit & Self-Learning Loop
> Adapted from JSM `/review`, `egm-lite` Goldfish rubric, `/bughunter`, and `/ponytail-review`. Run AFTER implementing every milestone.

## Audit Layers (Zero Flattery — Report Defects First!)
1. **Plan & Contract Alignment:** Does `git diff` satisfy every requirement and exact wire contract (`POST /v1/chat/completions`, `X-Tomato-Chaos`, `/api/eval/team`, `/api/eval/providers`, `"auto"` routing) with zero unrelated edits?
2. **Hot-Path, Concurrency & State Safety:**
   - Zero Postgres writes, shadow awaits, or blocking calls on `/v1/chat/completions` hot path?
   - `undici` bodies drained/destroyed on retry/abort? SSE buffered by `\n\n`?
   - Chaos header strictly request-scoped (never trips shared circuit breaker)?
   - Redis Lua atomic RPM + `micro_inr` reservation + accurate reconcile (including stream abort worst-case)?
3. **Security & Privacy (`/bughunter` pass):**
   - PII redacted BEFORE upstream call, BEFORE semantic cache embedding, AND BEFORE logs/traces?
   - `team_id` filter enforced on EVERY semantic cache query & tenant query?
   - Parameterized SQL only? API keys SHA-256 hashed + constant-time compare? Zero raw secrets in logs/git?
   - Eval hooks gated strictly by `ENABLE_EVAL_HOOKS=true`?
4. **Tests & YAGNI (`/tdd` + `/ponytail`):**
   - Do edge cases have real failing-first tests (not mock tautologies)?
   - Any dead code, speculative abstraction, or bloated helper deletable without losing behavior?

## Self-Learning Update (MANDATORY)
- Classify findings `[P0]` blocker / `[P1]` defect / `[P2]` polish / `[P3]` nit.
- Fix all `[P0]` and `[P1]` findings and re-run the full relevant test suite.
- **Append every `[P0]`/`[P1]` root cause + prevention rule to `docs/context/review.md`** as `L-XXX` so future sessions never repeat it!
- Update `docs/context/progress-tracker.md` and `docs/context/memory.md`.
