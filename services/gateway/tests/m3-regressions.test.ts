import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { ProvidersConfigSchema, type ProvidersConfig } from '@tomato/contracts';
import { buildGatewayApp } from '../src/app.js';
import { InMemoryKeyStore, hashApiKey } from '../src/auth.js';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { Router } from '../src/router.js';
import { InMemoryLedger } from '../src/ledger.js';
import { InMemoryTracePublisher } from '../src/trace-publisher.js';

const PEPPER = 'regression-pepper-32bytes-00000000';
const VALID_KEY = 'tm_live_regkid_regsecret';
const VALID_HMAC = hashApiKey(VALID_KEY, PEPPER);

const servers: Server[] = [];

async function startHttp(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

function loadProviders(urls: Record<string, string>): ProvidersConfig {
  const base = JSON.parse(
    readFileSync(new URL('../../../config/providers.json', import.meta.url), 'utf8'),
  ) as ProvidersConfig;
  const parsed = ProvidersConfigSchema.parse(base);
  return parsed.map((p) => ({
    ...p,
    base_url: urls[p.id] ?? p.base_url,
    enabled_by_default: Boolean(urls[p.id]),
  }));
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
});

describe('M3 regressions & Kavrail headers', () => {
  it('reserves worst-case across paid fallback when primary is free ($0)', async () => {
    const freeUrl = await startHttp((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'boom' } }));
    });
    const paidUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: '1', object: 'chat.completion', created: 1, model: 'gemini', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
    });

    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'regkid', keyHmac: VALID_HMAC, teamId: 't-budget', revokedAt: null, budgetMicroInr: 10 });
    const ledger = new InMemoryLedger();
    const router = new Router({
      providers: loadProviders({ nvidia: freeUrl, gemini: paidUrl }),
      env: { NVIDIA_API_KEY: 'k1', GEMINI_API_KEY: 'k2' },
    });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router,
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
      ledger,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello world' }], max_tokens: 100 }),
      });
      expect(res.status).toBe(429);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('budget_exceeded');
    } finally {
      await app.close();
    }
  });

  it('upstream 400 returns 400 directly and settles lease to 0n', async () => {
    const url = await startHttp((_req, res) => {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad arg', type: 'invalid_request_error', code: '400' } }));
    });
    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'regkid', keyHmac: VALID_HMAC, teamId: 't-400', revokedAt: null, budgetMicroInr: 500 });
    const ledger = new InMemoryLedger();
    const tracePublisher = new InMemoryTracePublisher();
    const router = new Router({ providers: loadProviders({ 'mock-fast': url }) });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router,
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
      ledger,
      tracePublisher,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'bad' }] }),
      });
      expect(res.status).toBe(400);
      expect(tracePublisher.events.at(-1)?.status_code).toBe(400);
      // Confirm lease was freed (full 500 micro_inr remains reservable).
      const check = await ledger.reserve({ requestId: 'after-400', kid: 'regkid', teamId: 't-400', worstCaseMicro: 500n, budgetMicroInr: 500 });
      expect(check.ok).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('stream without usage chunk estimates prompt_tokens from real messages, not model name', async () => {
    const url = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('data: {"id":"s1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'regkid', keyHmac: VALID_HMAC, teamId: 't-sse', revokedAt: null });
    const tracePublisher = new InMemoryTracePublisher();
    const router = new Router({ providers: loadProviders({ 'mock-fast': url }) });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router,
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
      tracePublisher,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    const longPrompt = 'order-detail '.repeat(60);
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${VALID_KEY}`,
          'X-Kavrail-Trace-Parent': 'parent_abc-123!@#',
        },
        body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: longPrompt }] }),
      });
      expect(res.status).toBe(200);
      await res.text();
      expect(res.headers.get('x-kavrail-provider')).toBe('mock-fast');
      const evt = tracePublisher.events.at(-1);
      expect(evt?.prompt_tokens).toBeGreaterThan(200);
      expect(evt?.parent_trace_id).toBe('parent_abc-123');
    } finally {
      await app.close();
    }
  });

  it('X-Kavrail-Chaos header isolates failure without tripping shared breaker', async () => {
    const fastUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'f', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'fast' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
    const qualUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'q', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'qual' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'regkid', keyHmac: VALID_HMAC, teamId: 't-chaos', revokedAt: null });
    const breaker = new CircuitBreaker({ failureThreshold: 1 });
    const router = new Router({ providers: loadProviders({ 'mock-fast': fastUrl, 'mock-quality': qualUrl }) });
    const app = buildGatewayApp({ keyStore, apiKeyPepper: PEPPER, router, breaker, enableChaosHeader: true });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const r1 = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}`, 'X-Kavrail-Chaos': 'fail-provider=mock-fast' },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r1.headers.get('x-kavrail-provider')).toBe('mock-quality');
      const r2 = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r2.headers.get('x-kavrail-provider')).toBe('mock-fast');
    } finally {
      await app.close();
    }
  });
});
