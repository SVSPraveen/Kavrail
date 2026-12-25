# Pinned Library & Wire-Protocol Cheat Sheet
> Anti-hallucination reference for VS Code Cline (especially 30B–120B coder models). Verify package versions before installing; NEVER invent non-existent SDK methods.

## 1. OpenAI `/v1/chat/completions` Wire Contract
- Request fields: `model` (string, accept `"auto"` or unknown names!), `messages` (`[{role, content, tool_calls?, tool_call_id?, name?}]`), `stream` (bool), `stream_options` (`{include_usage: true}`), `tools`, `tool_choice`, `temperature`, `max_tokens`, `response_format` (`{type: "json_schema", json_schema: {name, schema, strict?}}`).
- Non-stream response: `{id, object: "chat.completion", created, model, choices: [{index, message: {role: "assistant", content, tool_calls?}, finish_reason}], usage: {prompt_tokens, completion_tokens, total_tokens}}`.
- Stream (`text/event-stream`):
  - Headers: `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
  - Each event: `data: {"id":"...","object":"chat.completion.chunk","created":...,"model":"...","choices":[{"index":0,"delta":{...},"finish_reason":null}]}\n\n`.
  - Final usage chunk (if provider emits it or requested via `stream_options: {include_usage: true}`): `choices: []`, `usage: {prompt_tokens, completion_tokens, total_tokens}`.
  - Stream terminator: `data: [DONE]\n\n`.
- **Gotcha**: Upstream chunks can split mid-JSON across TCP packets! Buffer by `\n\n` (or `\r\n\r\n`) boundary — NEVER `JSON.parse(chunk)` directly.

## 2. TypeScript Stack (`services/gateway`, `services/control-plane`, `services/trace-worker`)
- **Node**: Pin `node:22-alpine` in Dockerfiles (host has `v26.12.1`, `pnpm 12.15.0`). Pin `zod@^3.23` to avoid v4 API hallucinations.
- **Fastify (`fastify@^5`)**:
  - For raw SSE streaming: call `reply.hijack()` before writing directly to `reply.raw` (`reply.raw.writeHead(200, {...})`, `reply.raw.write(...)`, `reply.raw.end()`). Always listen to `request.raw.on('close', () => abortController.abort())` to cancel upstream streams on client disconnect.
  - Register CORS via `@fastify/cors` only on control-plane routes; keep gateway lean.
- **undici (`undici@^7`)**:
  - Use a shared `new Agent({ connections: 64, keepAliveTimeout: 30_000, pipelining: 1 })` dispatcher per provider.
  - Call `request(url, { method: 'POST', headers, body, dispatcher, signal: AbortSignal.timeout(ms), headersTimeout: ms, bodyTimeout: ms })`.
  - If rejecting or retrying early, always drain/cancel `res.body.dump()` or `res.body.destroy()` to prevent socket leaks!
- **ioredis (`ioredis@^5`)**:
  - Redis Streams: `redis.xadd('tomato:traces', 'MAXLEN', '~', '50000', '*', 'payload', JSON.stringify(evt))`.
  - **Consumer groups**: `xgroup('CREATE', stream, group, '0', 'MKSTREAM')` (ignore `BUSYGROUP`), `xreadgroup('GROUP', group, consumer, 'COUNT', 100, 'BLOCK', 1000, 'STREAMS', stream, '>')`, `xautoclaim(stream, group, consumer, 30000, '0-0', 'COUNT', 50)` for stale recovery, `xack(stream, group, ...ids)`.
  - **Caddy (`infra/caddy/Caddyfile`)**: MUST include `flush_interval -1` on `/v1/*`, avoid `encode gzip` on `text/event-stream`, strip spoofable headers (`request_header -X-Team-Id`), and cap request body (`request_body { max_size 2MB }`).
  - Lua scripts: `redis.defineCommand('checkRpmAndBudget', { numberOfKeys: 2, lua: '...' })`.
- **pg (`pg@^8`) + pgvector**:
  - Image: `pgvector/pgvector:pg16`.
  - Schema: `CREATE EXTENSION IF NOT EXISTS vector;` and `embedding vector(384)` (or configured dim matching embedder).
  - Cosine distance query (isolated per team!):
    `SELECT id, response_json, 1 - (embedding <=> $2::vector) AS similarity FROM semantic_cache WHERE team_id = $1 AND expires_at > NOW() AND (1 - (embedding <=> $2::vector)) >= $3 ORDER BY embedding <=> $2::vector LIMIT 1`.
  - Pass vector string formatted as `"[0.1,0.2,...]"` (strictly validated finite floats, no NaN/Infinity!).
  - Index: `CREATE INDEX IF NOT EXISTS idx_semantic_cache_vec ON semantic_cache USING hnsw (embedding vector_cosine_ops);` (plus btree index on `(team_id, expires_at)`).
- **zod (`zod@^3`)**, **ajv (`ajv@^8`)** + `ajv-formats` for `json_schema` validation, **vitest (`vitest@^3`)**.
- **Embedder options (HTTP-only — ZERO ONNX/`@huggingface/transformers` inside `gateway`!)**:
  - Call `EMBEDDING_PROVIDER_URL` (OpenAI-compat `/v1/embeddings`, e.g. Gemini, OpenAI, or local Ollama/OmniRoute `nomic-embed-text`). If unset, cache gracefully degrades to fail-open miss!
  - Pin ONE `EMBEDDING_DIM=384` (fail fast on startup if DB column dimension mismatches). Skip HNSW index until >10k rows (exact cosine scan suffices for local/hackathon scale with instant boot).

## 3. OpenAI-Compatible Provider Base URLs (Verify keys at runtime!)
- **Groq**: `https://api.groq.com/openai/v1` (Bearer `GROQ_API_KEY`)
- **Google Gemini (OpenAI compat)**: `https://generativelanguage.googleapis.com/v1beta/openai` (Bearer `GEMINI_API_KEY`)
- **OpenAI**: `https://api.openai.com/v1` (Bearer `OPENAI_API_KEY`)
- **OpenRouter**: `https://openrouter.ai/api/v1` (Bearer `OPENROUTER_API_KEY`)
- **Local Mock Provider (CI / load-test / offline demo)**: `services/mock-provider` (deterministic SSE chunks, tool calls, token counts, artificial latency jitter, fault injection — enables real 50-stream overhead benchmark excluding provider time!)
- Never hardcode model names as infallible — define provider registry in `config/providers.json` (editable via env/DB).

## 4. Python Stack (`services/eval-runner`, `services/refund-agent`)
- Python `3.13`, `fastapi`, `uvicorn`, `httpx`, `pydantic>=2.7`, `langgraph>=0.2`, `pytest`, `pytest-asyncio`, `redis>=5`, `psycopg[binary]>=3`.
- **LangGraph Subgraph pattern**:
  ```python
  from typing import TypedDict
  from langgraph.graph import StateGraph, START, END

  class IntakeState(TypedDict):
      user_message: str
      order_id: str | None
      clarify_attempts: int
      intent: str

  intake_builder = StateGraph(IntakeState)
  # add_node(...), add_conditional_edges(...), add_edge(..., END)
  intake_subgraph = intake_builder.compile()

  parent_builder = StateGraph(AgentState)
  parent_builder.add_node("intake", intake_subgraph)  # or wrapper node mapping state cleanly
  parent_builder.add_node("order_policy", order_policy_subgraph)
  parent_builder.add_node("resolution", resolution_subgraph)
  ```
  - Pass explicit `recursion_limit` in `graph.ainvoke(state, config={"recursion_limit": 20})` AND track explicit counters (`max_repairs=1`, `max_clarify=2`).
  - **Ban**: Do NOT import `openai`, `anthropic`, `groq`, or `google.genai` in `services/refund-agent`. Use `httpx.AsyncClient` against `${TOMATO_GATEWAY_URL}/v1/chat/completions`.

## 5. Admin UI Stack (`apps/admin-ui`)
- Next.js App Router (TypeScript), Tailwind CSS, `lucide-react` (16px, stroke 1.5), `recharts` (for `LatencySpendChart`), `next/font/google` (`IBM_Plex_Sans`, `JetBrains_Mono`).
- Always declare `"use client"` only on interactive leaf components (charts, modals, agent chat, guardrails playground). Keep data-fetching layouts/wrappers clean.
