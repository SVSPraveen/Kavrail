# /recover — Failure Triage & Reset Workflow
> Adapted from the JSM engineering workflow (`/recover`). Stop blind retry loops immediately when fixes break other things or tests keep failing.

## Trigger
Use after **2 failed attempts** on the same bug, when a test fix breaks another test, or when the session feels polluted/confused.

## Diagnose ONE Mode (Choose Honestly)
1. **Targeted Fix (isolated bug):** Architecture is sound, root cause is proven by stack trace / minimal repro.
   - Action: Write a minimal failing repro test (`RED`), fix root cause once in shared code, re-run full suite, log `L-XXX` in `docs/context/review.md`.
2. **Hard Reset (polluted session or thrashing diff):** Agent edited 5+ files chasing symptoms or context got noisy.
   - Action: Record findings in `docs/context/review.md`, save crisp state via `/remember save`, revert uncommitted experimental sprawl (`git checkout -- <file>` only with user confirmation if unsure), start a fresh Cline task running `/remember restore`.
3. **Rethink (flawed design / seam mismatch):** Library limitation, protocol conflict (e.g., streaming vs JSON repair), or impossible contract under current design.
   - Action: Halt coding, run `/architect` to fix the spec in `docs/specs/` (and update `docs/context/architecture.md` + `docs/context/library-docs.md`), then re-implement cleanly.

## Anti-Loop Rule
NEVER suppress type errors (`@ts-ignore`, `any`), weaken/delete assertions, or skip tests to make red turn green.
