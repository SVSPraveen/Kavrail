# CLAUDE.md — Tomato AI Platform
Canonical operating instructions for Claude Code, VS Code Cline, and any coding agent working in this repository.

## Hard Safety Boundaries (NON-NEGOTIABLE)
- NEVER access, create, edit, move, or delete anything outside the workspace root (`Acciojobs/`).
- NEVER delete files/folders/volumes or run destructive commands (`rm`, `Remove-Item`, `del`, `git clean`, `git reset --hard`, `docker compose down -v`, `DROP TABLE`) without listing exact targets and waiting for explicit user approval.
- Ask before modifying any existing file outside the active prompt's explicit scope.

## Required Context (Read First Every Session)
- `docs/context/memory.md` — current session state & locked decisions
- `docs/context/progress-tracker.md` — what is done, active, and blocked
- `docs/context/review.md` — **self-learning mistake ledger (OBEY every `L-XXX` rule!)**
- `docs/context/project-overview.md` — exact endpoints, M1–M8 + G1–G3 checklist
- `docs/context/architecture.md` — locked multi-service topology & data flows
- `docs/context/constitution.md` — non-negotiable engineering principles
- `docs/context/code-standards.md` — TS/Node + Python/LangGraph coding standards
- `docs/context/library-docs.md` — pinned API & wire-protocol cheat sheet
- UI tasks only: `docs/context/ui-rules.md`, `docs/context/ui-tokens.md`, `docs/context/ui-registry.md`

## Core Rules
See `.clinerules/00-tomato-rules.md`. All workflows live in `.clinerules/workflows/`:
- `architect.md` (`/architect`) · `remember.md` (`/remember`) · `review.md` (`/review`) · `recover.md` (`/recover`) · `imprint.md` (`/imprint`) · `hallmark-audit.md` (`/hallmark-audit`) · `bughunter.md` (`/bughunter`)

## Hard Verification Rule
Never mark a milestone complete without running its concrete test/build command and updating `docs/context/progress-tracker.md`, `docs/context/memory.md`, and (for any bug/surprise) `docs/context/review.md`.
