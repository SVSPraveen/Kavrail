# /imprint — UI Pattern Extraction & Registry Sync
> Adapted from the JSM engineering workflow (`/imprint`). Run AFTER building or changing any component in `apps/admin-ui/`.

## Steps
1. Inspect the newly added/updated component(s) under `apps/admin-ui/src/components/`.
2. Verify it reuses tokens from `docs/context/ui-tokens.md` (zero raw hex codes, `lucide-react` 16px stroke 1.5, `tabular-nums`, weights `400–600`).
3. Update `docs/context/ui-registry.md`:
   - Change status from `PLANNED` -> `ACTIVE` (or add a new row if truly reusable).
   - Record exact path, props contract summary, and visual/accessibility notes (focus ring, empty/error states, responsive behavior).
4. If a pattern duplicated an existing component in `ui-registry.md`, note it for consolidation immediately rather than leaving two divergent variants.
