# /remember — Session Continuity & Memory Compression
> Adapted from the JSM engineering workflow (`/remember`). Prevents context loss and token burn across fresh VS Code Cline sessions.

## Usage
- `/remember save` — At the end of a milestone or before closing/resetting a chat session.
- `/remember restore` — At the start of a fresh chat session.

## `/remember save` Steps
1. Read `docs/context/progress-tracker.md` and latest git status/diff summary (`git status -s; git log -n 5 --oneline`).
2. Overwrite `docs/context/memory.md` concisely (under 80 lines!) keeping:
   - **Last Updated** date & milestone
   - **Locked Decisions** (do not drop still-valid constraints!)
   - **What Just Finished** (with exact passing verification command & exit code)
   - **Active Next Action** (exact next file/test/milestone)
   - **Open Unknowns / Blockers / Watchlist**
3. Confirm any newly learned bug/gotcha was also appended to `docs/context/review.md`.

## `/remember restore` Steps
1. Read `docs/context/memory.md`, `docs/context/progress-tracker.md`, and `docs/context/review.md`.
2. Summarize current state in <=5 lines (last verified milestone, active invariants, exact next step) and begin work without re-reading unchanged files unnecessarily.
