---
name: kavrail-eval
description: Create versioned prompts, run v1 vs v2 eval matrices across multiple models through Kavrail, and promote winning prompts with zero deploy.
---
# Kavrail Eval Skill
1. Register prompts via `POST /api/prompts` and append candidate versions with `POST /api/prompts/:promptId/versions` using `{{variable}}` placeholders.
2. Create repeatable datasets via `POST /api/evals/datasets` (`expected_substring` and/or `expected_json_keys`).
3. Queue a comparison matrix via `POST /api/evals/runs` (`v_from`, `v_to`, `models` length 1-4). The worker calls Kavrail's `/v1/chat/completions` with `X-Kavrail-Cache: bypass` so eval scores reflect live model output.
4. Promote the winner without redeploying via `POST /api/prompts/:promptId/promote` with `{"version": <n>}`; Redis pub/sub invalidates gateway prompt caches immediately.
