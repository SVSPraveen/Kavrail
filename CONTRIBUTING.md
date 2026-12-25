# Contributing to Kavrail

Contributions are welcome under **Apache-2.0** (`Copyright 2026 SVS Praveen`).

## Local Setup
Prerequisites: Node `>=22`, `pnpm`, Python `>=3.11`, and Docker (optional for full Compose stack).

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
pnpm -r build
python -m unittest discover -s services/refund-agent/tests -v
```

## Engineering Rules
- Write a failing regression test before fixing a bug (TDD).
- Never commit `.env`, API keys, or raw customer PII.
- Keep `COMPAT_PROFILE=tomato` public contracts (`POST /v1/chat/completions`, `X-Tomato-Chaos`, `/api/eval/team`, `/api/eval/providers`, `"model": "auto"`) backward compatible.
- Store money strictly as integer `micro_inr` (`1 INR = 1_000_000 micro_inr`).
- Run `pnpm -r typecheck && pnpm -r test && pnpm -r build` before opening a PR.
