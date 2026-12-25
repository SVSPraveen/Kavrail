---
name: kavrail-audit
description: Audit any AI app or MCP config using Kavrail security invariants (secrets, PII in tool_calls, MCP rug-pull pins, unbounded loops, missing budget caps).
---
# Kavrail Audit Skill
1. Scan outbound LLM prompts, `tool_calls[].function.arguments`, SSE deltas, and logs for API keys, DB URLs, emails, phones, Luhn cards, Verhoeff Aadhaar, and PAN.
2. Pin MCP `tools/list` SHA-256 hashes via `kavrail self-mcp` (`kavrail_verify_mcp_pin`) to detect silent tool description mutation.
3. Verify every agent loop has a monotonic counter + `LoopDetector` fingerprint + integer micro-unit budget cap.
4. Confirm `/api/eval/*` is disabled in production without explicit override and zero spoofable `X-Team-Id` headers trust client input.
