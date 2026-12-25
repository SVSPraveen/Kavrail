# AGENTS.md — Tomato AI Platform
Mirror pointer for agentic IDEs (Codex, Cursor, Continue, Cline, Antigravity).

1. Follow `CLAUDE.md` and `.clinerules/00-tomato-rules.md` as the single source of truth.
2. **Hard safety:** Stay strictly inside the workspace root (`Acciojobs/`). NEVER delete files/folders or run destructive commands (`rm`, `Remove-Item`, `git clean`, `git reset --hard`, `docker compose down -v`), and ask before modifying any existing file outside the active prompt's scope.
3. Read `docs/context/memory.md`, `docs/context/progress-tracker.md`, and `docs/context/review.md` before writing code.
4. Never modify unrelated files, never invent dependencies or metrics, never skip failing-test-first (TDD) for non-trivial logic, and always append newly discovered failure modes (`L-XXX`) to `docs/context/review.md`.
5. Exact public contracts on single origin `:8000`: `POST /v1/chat/completions`, `X-Tomato-Chaos: fail-provider=<name>`, `POST /api/eval/team`, `GET /api/eval/providers`, unknown model `"auto"` routing.
