# Tomato AI Platform — Cline Operating Rules
> Always loaded by VS Code Cline / compatible agents. Single source of truth lives in `docs/context/`.

## Hard Filesystem & Deletion Safety Boundaries (NON-NEGOTIABLE)
- **Workspace boundary:** NEVER read, create, edit, move, or delete any file or folder outside the active workspace root (`Acciojobs/`) without asking the user first and getting explicit approval.
- **No unapproved deletions:** NEVER delete files, folders, databases, volumes, or branches — and NEVER run destructive commands (`rm`, `rmdir`, `Remove-Item`, `del`, `git clean`, `git reset --hard`, `git checkout -- .`, `docker compose down -v`, `DROP TABLE`, `TRUNCATE`) — without first listing the exact target path/command, explaining why, and waiting for the user's explicit "yes".
- **Ask before modifying existing files outside task scope:** Only create or modify the exact files named in the current prompt. If another existing file needs to be modified, replaced, or overwritten, ask the user first before touching it.

## Before Starting ANY Task
1. Read `docs/context/memory.md`, `docs/context/progress-tracker.md`, and `docs/context/review.md`.
2. Read the spec/docs relevant to your task:
   - Backend / Gateway / Infra: `docs/context/architecture.md`, `docs/context/code-standards.md`, `docs/context/library-docs.md`.
   - Frontend / Admin UI: `docs/context/ui-rules.md`, `docs/context/ui-tokens.md`, `docs/context/ui-registry.md`.
3. Never assume a package API — check `docs/context/library-docs.md` and installed `package.json` / `pyproject.toml`.

## Engineering Discipline (Karpathy + Ponytail + TDD)
- **Smallest complete change**: Zero speculative abstractions, zero extra services beyond `docs/context/architecture.md`, zero unrequested features.
- **TDD Iron Law**: Write failing test FIRST -> watch it fail (`RED`) -> write minimal code to pass (`GREEN`) -> refactor cleanly -> run full relevant suite.
- **Surgical edits**: Do not touch unrelated files or silently refactor working modules.
- **Exact contracts**: NEVER rename `/v1/chat/completions`, `X-Tomato-Chaos: fail-provider=<name>`, `POST /api/eval/team`, `GET /api/eval/providers`, or break unknown model `"auto"` routing.
- **Privacy & Security**: Fail-closed PII redaction BEFORE upstream call AND BEFORE logs/traces. SHA-256 hash API keys at rest. Parameterized SQL only. Never log secrets or raw `Authorization` headers.
- **Money precision**: Integer `micro_inr` (`1 INR = 1_000_000`). Atomic Redis Lua check before upstream, reconcile exact provider token delta after.
- **Hot-path isolation**: Gateway NEVER awaits Postgres writes, shadow completions, or evals.

## LangGraph Rule
Divide workflows into focused **subgraphs** with narrow `TypedDict` state composed under a thin parent supervisor graph. Every cycle MUST have an explicit bounded counter and `recursion_limit`.

## Self-Learning Loop (After Finishing Every Task / Bug Fix)
1. If you hit a bug, test surprise, or library gotcha, **append a `L-XXX` rule to `docs/context/review.md`**.
2. Update `docs/context/progress-tracker.md` (checkboxes + verification command output summary).
3. Update `docs/context/memory.md` (compressed state for next session).
4. If you created/changed UI components, update `docs/context/ui-registry.md` (via `/imprint` workflow).
5. Run the milestone's verification command and paste the real exit result — NEVER fabricate pass statuses.

## Available Project Workflows (`.clinerules/workflows/`)
- `/architect` — Lock technical spec before coding a complex change (`docs/specs/`).
- `/remember` — Save/restore compressed context in `docs/context/memory.md`.
- `/review` — Multi-layer audit (plan alignment, security, edge cases, YAGNI) + append lessons to `docs/context/review.md`.
- `/recover` — Diagnose failures into Targeted Fix / Hard Reset / Rethink instead of thrashing.
- `/imprint` — Extract reusable UI component patterns into `docs/context/ui-registry.md`.
- `/hallmark-audit` — Anti-slop visual & accessibility audit against `ui-rules.md` and `ui-tokens.md`.
- `/bughunter` — End-of-milestone security & bug-hunting audit (source-to-sink trace, triage, regression test + fix, log `L-XXX` in `docs/context/review.md`).
