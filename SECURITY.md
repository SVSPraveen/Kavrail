# Security Policy

Thank you for helping keep **Kavrail** (`https://github.com/SVSPraveen/Kavrail`) secure.

## Reporting a Vulnerability
Please do **not** open a public GitHub issue for security vulnerabilities.
Report vulnerabilities privately via GitHub Security Advisories on https://github.com/SVSPraveen/Kavrail/security/advisories/new.

Include:
- Affected component and exact file/line or endpoint.
- Minimal reproduction steps (never include real user PII or production API keys).
- Expected vs actual security behavior.

## Production Deployment Checklist
- Set `API_KEY_PEPPER` to at least 32 random hex bytes (`NODE_ENV=production` refuses startup below 16 chars).
- Set `ADMIN_API_TOKEN` (required in production unless `ALLOW_UNAUTH_ADMIN=true`).
- Keep `ENABLE_EVAL_HOOKS=false` in production; if enabled, also set `ALLOW_PROD_EVAL_HOOKS=true` and `EVAL_SECRET` (>=16 chars).
- Keep `ENABLE_CHAOS_HEADER=false` in production (defaulted off when `NODE_ENV=production`).
- Rotate Postgres credentials from `.env.example` defaults and never commit `.env`.
