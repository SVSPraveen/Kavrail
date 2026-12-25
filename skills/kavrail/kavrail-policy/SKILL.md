---
name: kavrail-policy
description: Author and validate Kavrail team routing policies, integer micro_inr budgets, RPM limits, blocked topics, PII modes, and shadow traffic rules.
---
# Kavrail Policy Skill
1. Use `PATCH /api/teams/:teamId` to configure `route_policy` (`cheapest`, `fastest`, `best_quality`), `budget_inr` (converted to exact integer `micro_inr` on write), `rpm`, `blocked_topics`, and `pii_mode`.
2. Never allow client request bodies to override `route_policy` — routing policy is resolved exclusively from the authenticated API key's team record.
3. Only enable `shadow_enabled: true` against providers where `allowed_for_shadow: true` in `config/providers.json`; shadow requests always run pre-redacted, with zero tool execution and zero retries.
4. Use `POST /api/eval/team` only when `ENABLE_EVAL_HOOKS=true` (blocked in production unless `ALLOW_PROD_EVAL_HOOKS=true`).
