# UI Design Tokens — Kavrail (`apps/admin-ui`)
> Grounded via `ui-ux-pro-max` (`Dark Mode (OLED)` developer observability system) + `unslop` neutral-ramp restraint.
> Copy these exact CSS custom properties into `apps/admin-ui/src/app/globals.css`. No raw hex codes inside feature components!

## 1. Direction (5-line `unslop` anchor)
- **Product**: Self-hosted LLM gateway & control plane for 40 engineering teams tracking latency, outages, PII redaction, prompt evals, and ₹ spend.
- **Character**: Exact, quiet, night-shift instruments.
- **World**: Distributed-systems telemetry console and terminal logs on deep slate glass.
- **Moments**: One rich multi-series latency/cost chart (`p50`/`p95` + provider mix) and the live Refund Agent LangGraph trace waterfall.
- **Signature**: Crisp monospace status tags (`cb:closed`, `cache:hit`, `fallback:groq`) paired with a 6px solid live-dot indicator — used sparingly for runtime state only.

## 2. Color Ramp & Semantic Tokens (WCAG AA >= 4.5:1 verified)
```css
:root {
  /* Surfaces (neutral slate ramp — zero hue washes, zero glows) */
  --bg-canvas:        #0B0F19;   /* App background */
  --bg-surface:       #111827;   /* Cards, sidebar, header */
  --bg-elevated:      #1B2336;   /* Hover rows, modals, popovers */
  --bg-inset:         #0D1321;   /* Code blocks, tables header, inputs */

  /* Hairline borders */
  --border-subtle:    rgba(248, 250, 252, 0.08);
  --border-default:   rgba(248, 250, 252, 0.14);
  --border-focus:     #22C55E;

  /* Text hierarchy (3 roles only) */
  --text-primary:     #F8FAFC;   /* ~18:1 on --bg-canvas */
  --text-secondary:   #CBD5E1;   /* ~12:1 on --bg-canvas */
  --text-muted:       #94A3B8;   /* ~6.4:1 on --bg-canvas, ~5.5:1 on --bg-surface */

  /* Single chrome accent (Run Green — used sparingly for primary CTA, active nav, live dot) */
  --accent:           #22C55E;
  --accent-hover:     #16A34A;
  --accent-ink:       #062814;   /* Text on --accent (6.97:1) / --accent-hover (4.82:1) */
  --accent-soft:      rgba(34, 197, 94, 0.12);

  /* Semantic status (only for data meaning, never decoration) */
  --status-ok:        #22C55E;
  --status-warn:      #F59E0B;
  --status-warn-soft: rgba(245, 158, 11, 0.12);
  --status-err:       #EF4444;
  --status-err-soft:  rgba(239, 68, 68, 0.12);
  --status-info:      #38BDF8;
  --status-info-soft: rgba(56, 189, 248, 0.12);

  /* Chart series (hierarchical: primary accent + muted steps) */
  --chart-1:          #22C55E;   /* Primary tracked metric (p95 or spend) */
  --chart-2:          #94A3B8;   /* Baseline / p50 */
  --chart-3:          #38BDF8;   /* Fallback / shadow candidate */
  --chart-4:          #F59E0B;   /* Error / budget threshold */

  /* Radii (nested: inner = outer - padding, >= 4px) */
  --radius-control:   8px;
  --radius-card:      12px;
  --radius-panel:     16px;
  --radius-dot:       9999px;

  /* Spacing (4px base grid) */
  --space-1: 4px;  --space-2: 8px;  --space-3: 12px; --space-4: 16px;
  --space-5: 20px; --space-6: 24px; --space-8: 32px; --space-12: 48px;

  /* Motion (single curve, fast feedback, no bounce) */
  --ease-out: cubic-bezier(0.2, 0.8, 0.2, 1);
  --dur-fast: 140ms;
  --dur-med:  220ms;
}
```

## 3. Typography (`IBM Plex Sans` + `JetBrains Mono`)
- Load via `next/font/google`: `IBM_Plex_Sans` (400, 500, 600) and `JetBrains_Mono` (400, 500).
- **UI body**: `14px`, line-height `1.5`, weight `400`, sentence case.
- **Page title**: `24px`, line-height `1.25`, weight `500`, tracking `-0.02em`.
- **Section heading**: `15px`, line-height `1.4`, weight `500`.
- **KPI figure**: `28px`, `JetBrains Mono`, weight `500`, `font-variant-numeric: tabular-nums`.
- **Meta / badges / table numbers**: `12px–13px`, `JetBrains Mono`, `tabular-nums`, NEVER negative tracking on small text.
- **Currency**: Consistent INR formatting via `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })` (e.g., `₹1,248.50`).
