# /hallmark-audit — Anti-Slop UI Craft Audit
> Inspired by Hallmark's self-linting & fresh-context audit discipline combined with `unslop` and `ui-ux-pro-max`. Run on every screen in `apps/admin-ui/` before closing UI milestones.

## Automated Text Scan (run in repo root)
Search `apps/admin-ui/src` for banned slop tells:
- Raw hex colors (`#[0-9a-fA-F]{3,8}`) outside `globals.css`
- Gradient classes (`bg-gradient-`, `from-purple`, `via-pink`, `bg-clip-text`)
- Glows/pulse/scale slop (`animate-pulse`, `animate-ping`, `transition-all`, `hover:scale`, `shadow-lg shadow-`)
- Emojis in JSX labels/buttons/headings
- Font weights `font-bold`, `font-extrabold`, `font-black` (`>600`)
- Greeting/hype copy (`Welcome back`, `AI-powered`, `Supercharge`, `PRO`, `New`, `!`)
- Uppercase tracked nav/section labels (`uppercase tracking-`)

## Manual Craft & Accessibility Pass
1. Check every spacing step aligns to the `4px` grid (`240px` sidebar, `34px` nav rows, consistent card padding).
2. Check visual hierarchy: 1 dominant chart (`LatencySpendChart`), compact numeric `StatCard`s (zero sparklines/icons stuffed inside), quiet chrome + `#22C55E` used sparingly.
3. Verify table states: header, default, hover, selected, and `:focus-visible` ring are visually distinct.
4. Verify keyboard navigation, `>= 4.5:1` contrast, `prefers-reduced-motion`, chart legend/tooltip/SR fallback, and responsive layout at `375px`, `768px`, `1024px`, `1440px` with zero horizontal overflow.
5. Fix every `[P0]`/`[P1]` finding, re-run `pnpm --filter @tomato/admin-ui build`, log any recurring mistake in `docs/context/review.md`, and run `/imprint`.
