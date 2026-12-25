# UI Component Registry — Kavrail (`apps/admin-ui`)
> Living registry updated via `/imprint`. Status verified against `apps/admin-ui/src/components/` and `/hallmark-audit` (0 violations outside `globals.css` design tokens).

## Active Components
| Component | Path | Purpose | Status |
| --- | --- | --- | --- |
| `AppShell` | `apps/admin-ui/src/components/app-shell.tsx` | 240px OLED-dark sidebar, mobile drawer, Apache-2.0 & GitHub link (`FlaskConical` for Prompts & evals) | `ACTIVE` |
| `ui.tsx` primitives (`PageHeader`, `StatCard`, `StatusBadge`, `EmptyState`, `ErrorBanner`) | `apps/admin-ui/src/components/ui.tsx` | Shared token-compliant header, tabular-nums KPI card, monospace pill, empty/error states | `ACTIVE` |
| `LatencySpendChart` | `apps/admin-ui/src/components/latency-spend-chart.tsx` | Latency/spend visualization using `--chart-1..4` tokens | `ACTIVE` |

## App Router Pages (Zero `app/api/*` Routes)
- `/` — Overview (`page.tsx`)
- `/traces` — Trace explorer & waterfall (`traces/page.tsx`)
- `/teams` — Teams, budgets, RPM, keys (`teams/page.tsx`)
- `/prompts` — Prompts & evals, zero-deploy promote (`prompts/page.tsx`)
- `/shadow` — Shadow traffic comparison (`shadow/page.tsx`)
- `/guardrails` — PII & blocked-topics lab (`guardrails/page.tsx`)
- `/agent` — Refund agent runner calling `/api/agent/resolve` (`agent/page.tsx`)
