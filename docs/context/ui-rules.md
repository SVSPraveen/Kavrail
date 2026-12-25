# UI Rules — Tomato AI Platform
> Synthesizes `ui-ux-pro-max`, `unslop`, and Hallmark anti-slop auditing. Every PR/milestone touching `apps/admin-ui` MUST pass these checks before reporting done.

## Hard Anti-Slop Bans (Zero Tolerance)
- NO purple/indigo/pink gradients, gradient text, radial glow blobs, neon borders, glassmorphism blur cards, or colored drop shadows.
- NO emojis as icons or labels (e.g., no rocket, sparkle, warning, robot emojis). Use `lucide-react` ONLY (`16px`, `strokeWidth={1.5}` uniformly).
- NO `PRO`, `New`, `Beta`, or `AI-Powered` hype badges.
- NO greeting headlines ("Welcome back!"), exclamation marks in UI copy, or uppercase tracked labels (`NAVIGATION` -> `Navigation`).
- NO `animate-pulse`, `animate-ping` on static elements, `transition-all`, `hover:scale` on cards, or width/height layout animations. Use `transition-colors` / `transition-[transform,opacity]`.
- NO raw hex literals in JSX/TSX components — reference semantic variables from `docs/context/ui-tokens.md`.
- NO font weights above `600` (use size + color hierarchy, weights `400/500/600`).
- NO placeholder junk data (`123,456`, `[X]`, `Lorem ipsum`, `Team A` dummy rows when empty — show honest empty states with one crisp action!).

## Layout & App Proportions
- Full-viewport desktop shell: `240px` fixed left sidebar (`<=7` nav groups, `34px` row height, `16px` icon column) + fluid main area (`max-w-[1440px]`, `24px–32px` padding).
- Responsive down to `375px` (sidebar collapses to drawer), `768px`, `1024px`, `1440px` with zero horizontal page scroll.
- Varying grid rhythm: e.g., 4 compact stat cards (label + tabular figure + explicit comparison delta — NO sparklines/icons stuffed inside!) above **1 wide primary chart** + **1 narrow ranked list/table**. Never 4 identical charts side by side.
- Table rows must visually separate: header (`--bg-inset`), default row, hover (`--bg-elevated`), selected (`--accent-soft` + left 2px bar), and visible keyboard `:focus-visible` ring.

## Accessibility & Verification
- WCAG AA contrast `>= 4.5:1` on all text and buttons.
- All interactive controls keyboard-reachable with visible `--border-focus` ring; `scroll-padding-top` offsets sticky headers so focus is never obscured.
- Respect `prefers-reduced-motion: reduce`.
- Every chart includes text legend, interactive tooltip, and accessible tabular fallback/summary (`ui-ux-pro-max` bullet/line rule: color alone never carries meaning).
- Minimum touch target `44×44px` on mobile controls, `cursor-pointer` on all clickable rows/buttons.
- After building any UI screen, run `/hallmark-audit` + `/imprint` to record reusable components in `docs/context/ui-registry.md`.

## Planned Admin UI Routes
1. `/` — Overview (p50/p95 overhead, error rate, cache hit rate, INR spend by team, circuit breaker status rail)
2. `/traces` — Trace explorer with filter bar + slide-over span detail (PII redaction count, fallback chain, LangGraph parent/child waterfall)
3. `/teams` — Teams, API keys (create-once reveal modal, revoke), RPM & ₹ budgets, routing policy (`cheapest`/`fastest`/`best_quality`), blocked topics
4. `/prompts` — Prompt registry (`v1`, `v2`, `{{var}}` preview), eval dataset editor, v1-vs-v2 × 2-model comparison matrix, zero-deploy Promote button
5. `/shadow` — Shadow traffic config + comparison report (latency delta, ₹ delta, JSON validity, divergence examples)
6. `/guardrails` — Interactive PII redaction & blocked-topic tester + JSON-schema repair inspector (calls gateway safely)
7. `/agent` — Live Refund Resolution Agent sandbox (mock orders side panel + chat + live link straight to its Gateway trace waterfall!)
