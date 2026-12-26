import http from 'http';
import type { AddressInfo } from 'net';
import { describe, expect, it, vi } from 'vitest';
import { buildGatewayApp } from '../src/app.js';
import { hashApiKey, InMemoryKeyStore } from '../src/auth.js';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { validateJsonAgainstSchema } from '../src/json-repair.js';
import { InMemoryLedger } from '../src/ledger.js';
import { checkBlockedTopics, redactPiiText, StreamOverlapRedactor } from '../src/pii-redactor.js';
import { Router } from '../src/router.js';
import {
  HttpEmbedder,
  InMemorySemanticCacheStore,
  resolveEmbeddingConfig,
  SemanticCacheService,
} from '../src/semantic-cache.js';

describe('Audit fixes: embeddings, guardrails, schema safety, and gateway resilience', () => {
  it('resolveEmbeddingConfig falls back to Gemini gemini-embedding-001 without leaking GEMINI_API_KEY to custom URLs', () => {
    const gemini = resolveEmbeddingConfig({ GEMINI_API_KEY: 'gem-key' });
    expect(gemini?.url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/embeddings');
    expect(gemini?.model).toBe('gemini-embedding-001');
    expect(gemini?.apiKey).toBe('gem-key');
    expect(gemini?.dim).toBe(384);

    const custom = resolveEmbeddingConfig({
      EMBEDDING_PROVIDER_URL: 'https://embed.example.com/v1/embeddings',
      GEMINI_API_KEY: 'must-not-leak',
    });
    expect(custom?.apiKey).toBe('');
    expect(custom?.model).toBe('@cf/baai/bge-small-en-v1.5');

    expect(resolveEmbeddingConfig({ GEMINI_API_KEY: 'gem-key', SEMANTIC_CACHE_ENABLED: 'false' })).toBeUndefined();
  });

  it('HttpEmbedder L2-normalizes truncated vectors and SemanticCacheService embeds once per miss', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ data: [{ embedding: [3, 4] }] }), { status: 200 })) as typeof fetch;
    try {
      const emb = new HttpEmbedder('https://example.com/embeddings', 'k', 'gemini-embedding-001', 2);
      const vec = await emb.embed('hello');
      const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0));
      expect(norm).toBeCloseTo(1, 5);
    } finally {
      globalThis.fetch = origFetch;
    }

    let embedCalls = 0;
    const svc = new SemanticCacheService({
      store: new InMemorySemanticCacheStore(),
      embedder: {
        async embed() {
          embedCalls += 1;
          return [1, 0];
        },
      },
      embeddingDim: 2,
      similarityThreshold: 0.9,
    });
    const miss = await svc.getWithEmbedding('t1', 's1', 'hi');
    expect(miss.hit).toBeNull();
    await svc.set('t1', 's1', 'hi', { ok: true }, miss.embedding);
    expect(embedCalls).toBe(1);
    const hit = await svc.get('t1', 's1', 'hi');
    expect(hit).toEqual({ ok: true });
  });

  it('json-repair rejects nested-quantifier ReDoS pattern schemas before running Ajv', () => {
    const res = validateJsonAgainstSchema('{"x":"aaaaaaaaaaaaaaaaaaaaaaaa!"}', {
      type: 'object',
      properties: { x: { type: 'string', pattern: '^(a+)+$' } },
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/unsafe|pattern/i);
  });

  it('pii-redactor strips soft hyphen, bidi controls, Unicode Tags, checks message.name, and caps StreamOverlapRedactor', () => {
    const fakeKey = `nvapi-${'UNICODE0123456789ABCDEF'}`;
    expect(redactPiiText(`n\u00ADv\u202Ea\u{E0041}pi-${'UNICODE0123456789ABCDEF'}`).text).not.toContain(fakeKey);
    expect(redactPiiText(`n\u00ADv\u202Ea\u{E0041}pi-${'UNICODE0123456789ABCDEF'}`).count).toBeGreaterThanOrEqual(1);
    expect(checkBlockedTopics([{ role: 'user', name: 'we\u00ADapons', content: 'hello' }], ['weapons'])).toBe('weapons');

    const red = new StreamOverlapRedactor(512);
    const out = red.push('postgres://u:p@' + 'a'.repeat(12_000)) + red.flush();
    expect(out).toContain('[REDACTED_OVERSIZED_TOKEN]');
  });

  it('gateway enforces token_budget: 0 on free $0 model, releases half_open probe on 400/401, and avoids fake [DONE] on broken stream', async () => {
    let mode: '400' | 'broken_sse' = '400';
    const upstream = http.createServer((_req, res) => {
      if (mode === '400') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'bad', type: 'invalid_request_error', code: '400' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n');
      res.destroy();
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

    try {
      const pepper = 'audit-pepper-1234567890';
      const freeKey = 'tm_live_kfree_secret123';
      const zeroTokKey = 'tm_live_kzero_secret123';
      const store = new InMemoryKeyStore();
      store.add({ kid: 'kfree', keyHmac: hashApiKey(freeKey, pepper), teamId: 't-free', revokedAt: null, tokenBudget: null });
      store.add({ kid: 'kzero', keyHmac: hashApiKey(zeroTokKey, pepper), teamId: 't-zero', revokedAt: null, tokenBudget: 0 });

      const breaker = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 0 });
      const app = buildGatewayApp({
        keyStore: store,
        apiKeyPepper: pepper,
        router: new Router({
          providers: [{
            id: 'mock-fast',
            base_url: url,
            env_key: 'MOCK_PROVIDER_URL',
            enabled_by_default: true,
            allowed_for_shadow: false,
            priority: 1,
            pricing_note: 'test',
            models: [{ id: 'm1', input_micro_inr_per_1m: 0, output_micro_inr_per_1m: 0, quality_rank: 5, latency_rank_ms: 10, supports_tools: true, supports_stream: true }],
          }],
          env: { MOCK_PROVIDER_URL: url },
        }),
        breaker,
        enableChaosHeader: false,
        ledger: new InMemoryLedger(),
      });

      const rTok = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { Authorization: `Bearer ${zeroTokKey}` },
        payload: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      });
      expect(rTok.statusCode).toBe(429);
      expect(rTok.json().error.code).toBe('token_budget_exceeded');

      // Trip breaker -> half_open, then return 400 -> probe MUST be released immediately.
      breaker.recordFailure('mock-fast');
      const r400 = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { Authorization: `Bearer ${freeKey}` },
        payload: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      });
      expect(r400.statusCode).toBe(400);
      expect(breaker.isAvailable('mock-fast')).toBe(true);

      mode = 'broken_sse';
      const rSse = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { Authorization: `Bearer ${freeKey}` },
        payload: { model: 'auto', stream: true, messages: [{ role: 'user', content: 'hi' }] },
      });
      expect(rSse.body).not.toContain('data: [DONE]');

      await app.close();
    } finally {
      await new Promise<void>((r) => upstream.close(() => r()));
    }
  });
});
