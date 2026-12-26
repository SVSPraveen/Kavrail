# Executive Summary & Submission Pack — Kavrail

**Kavrail** is an Apache-2.0 fail-closed AI wire proxy, live switchboard, and runtime control plane for AI agents (India AI Open Hackathon submission — `COMPAT_PROFILE=tomato`).

- **Live Dashboard:** https://kavrail.vercel.app
- **Live Gateway & API (use directly for SSE & automated grading):** https://kavrail.onrender.com
- **Public Repo:** https://github.com/SVSPraveen/Kavrail (`Apache-2.0`, creator **SVS Praveen**)
- **Hosting Stack (`\$0/mo`):** Render Free (`services/all-in-one`, 512 MB RAM) + Neon Free Postgres (`pgvector`) + Redis Cloud Free 30 MB (`4/30` conns) + Vercel Hobby (`apps/admin-ui` rewrites).
- **Business Model:** Core stays Apache-2.0 forever; optional future managed cloud (SSO, SOC2, multi-region HA, SLA) would monetize teams that prefer not to self-host. (No fabricated revenue or buyer-panel metrics.)

## 90-Second Demo Video Script
1. **0:00–0:15 — Problem & Live Architecture:** Show `https://kavrail.vercel.app` live switchboard — 4 real providers (`NVIDIA NIM`, `Groq`, `Gemini`, `OpenRouter`) behind one OpenAI-compatible origin on `\$0` cloud infra.
2. **0:15–0:35 — Live Burst, PII Scrub & Chaos Failover:** Click **Replay demo burst**; show packets hitting `nvidia`, `openrouter`, `gemini`, `guardrail 403`, and `groq` failover with `pii=3` scrubbed before leaving the gateway.
3. **0:35–0:55 — Semantic Cache Proof:** Click **Replay demo burst** again; show `semantic-cache` hits (`0` tokens, `0 micro_inr`, Neon `pgvector` 384-dim Gemini embeddings, `droppedTraces: 0`).
4. **0:55–1:15 — Zero-Docker Agent Seatbelt:** Run `node packages/cli/dist/cli.js demo` in terminal — show HTTP proxy vault swap, MCP SHA-256 rug-pull block (`-32001`), loop breaker (`-32002`), and `10/10` canary self-test.
5. **1:15–1:30 — Verification & Close:** Show `/traces` waterfall drawer, `kavrail_redteam.py` `6/6 PASS`, and green GitHub Actions CI.

## Pre-Submission Freeze Checklist
- Rotate previously exposed GitHub PATs and Redis Cloud password.
- On Render: set `ENABLE_CHAOS_HEADER=true`, `ALLOW_PROD_DEMO_BURST=true` (for live demo), and confirm whether automated grading needs `ENABLE_EVAL_HOOKS=true`, `ALLOW_PROD_EVAL_HOOKS=true`, and either `EVAL_SECRET` or `ALLOW_UNAUTH_EVAL_HOOKS=true`.
- Keep Render warm during judging window with a free 10-minute `/healthz` ping (e.g. UptimeRobot / cron-job.org).
- Capture 2–3 Chrome screenshots + 10–15 s GIF into `README.md` above the fold and link the 90 s video.
