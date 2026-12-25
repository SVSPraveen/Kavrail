import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { ProvidersConfigSchema, type ProvidersConfig } from '@tomato/contracts';
import { buildGatewayApp } from '../src/app.js';
import { InMemoryKeyStore, hashApiKey } from '../src/auth.js';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { Router } from '../src/router.js';
import { InMemoryTracePublisher } from '../src/trace-publisher.js';

const PEPPER = 'milestone-a-pepper-32bytes-00000';
const VALID_KEY = 'tm_live_makid_masecret';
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
  return ProvidersConfigSchema.parse(base).map((p) => ({
    ...p,
    base_url: urls[p.id] ?? p.base_url,
    enabled_by_default: Boolean(urls[p.id]),
  }));
}

function parseSseDataEvents(raw: string): Array<Record<string, unknown> | '[DONE]'> {
  const out: Array<Record<string, unknown> | '[DONE]'> = [];
  for (const block of raw.split(/\n\n/)) {
    for (const line of block.split(/\n/)) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (!payload) continue;
      if (payload === '[DONE]') out.push('[DONE]');
      else out.push(JSON.parse(payload) as Record<string, unknown>);
    }
  }
  return out;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
});

describe('Milestone A: Gemini primary model & Router env-override preservation', () => {
  it('config/providers.json places gemini-3.5-flash-lite at gemini.models[0] while keeping 3.5-flash and 3.8-flash', () => {
    const raw = JSON.parse(
      readFileSync(new URL('../../../config/providers.json', import.meta.url), 'utf8'),
    ) as ProvidersConfig;
    const gemini = raw.find((p) => p.id === 'gemini');
    expect(gemini).toBeDefined();
    expect(gemini!.models[0]?.id).toBe('gemini-3.5-flash-lite');
    const ids = gemini!.models.map((m) => m.id);
    expect(ids).toContain('gemini-3.5-flash');
    expect(ids).toContain('gemini-3.8-flash');
  });

  it('GEMINI_MODEL=gemini-3.5-flash promotes overridden model WITHOUT erasing gemini-3.5-flash-lite', () => {
    const router = new Router({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        GEMINI_MODEL: 'gemini-3.5-flash',
      },
    });
    const autoCandidates = router.resolveCandidates({ model: 'auto' }, 'cheapest', ['gemini']);
    const autoModels = autoCandidates.map((c) => c.model);
    expect(autoModels).toContain('gemini-3.5-flash');
    expect(autoModels).toContain('gemini-3.5-flash-lite');
    expect(autoModels).toContain('gemini-3.8-flash');
    expect(new Set(autoModels).size).toBe(autoModels.length);

    // Direct request for gemini-3.5-flash-lite resolves it first (exact match).
    const liteCandidates = router.resolveCandidates(
      { model: 'gemini-3.5-flash-lite' },
      'cheapest',
      ['gemini'],
    );
    expect(liteCandidates[0]?.model).toBe('gemini-3.5-flash-lite');
  });

  it('custom GEMINI_MODEL not in providers.json prepends cloned entry while preserving all configured models', () => {
    const router = new Router({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        GEMINI_MODEL: 'gemini-custom-preview',
      },
    });
    const candidates = router.resolveCandidates({ model: 'auto' }, 'fastest', ['gemini']);
    const models = candidates.map((c) => c.model);
    expect(models).toContain('gemini-custom-preview');
    expect(models).toContain('gemini-3.5-flash-lite');
    expect(models).toContain('gemini-3.5-flash');
    expect(models).toContain('gemini-3.8-flash');
  });
});

describe('Milestone A: Safe Pino logging', () => {
  it('logs concise request summary & upstream error without leaking auth headers, API keys, or prompt content', async () => {
    const prevVitest = process.env.VITEST;
    const prevLogLevel = process.env.LOG_LEVEL;
    const capturedStdout: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);

    const failUrl = await startHttp((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'upstream overloaded' } }));
    });
    const okUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'cmpl_log',
        object: 'chat.completion',
        created: 1,
        model: 'openai/gpt-oss-120b',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      }));
    });

    process.env.VITEST = '';
    process.env.LOG_LEVEL = 'info';
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      capturedStdout.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;

    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'makid', keyHmac: VALID_HMAC, teamId: 't-log', revokedAt: null });
    const router = new Router({
      providers: loadProviders({ nvidia: failUrl, groq: okUrl }),
      env: { NVIDIA_API_KEY: 'nvapi-SUPERSECRETUPSTREAMKEY123456', GROQ_API_KEY: 'gsk_SUPERSECRETGROQKEY1234567890' },
    });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router,
      breaker: new CircuitBreaker({ failureThreshold: 3 }),
      enableChaosHeader: true,
    });
    try {
      const addr = await app.listen({ port: 0, host: '127.0.0.1' });
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${VALID_KEY}`,
        },
        body: JSON.stringify({
          model: 'auto',
          messages: [{ role: 'user', content: 'SECRET_PROMPT_DO_NOT_LOG_12345' }],
        }),
      });
      expect(res.status).toBe(200);
      await app.close();
    } finally {
      process.stdout.write = origWrite;
      if (prevVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = prevVitest;
      if (prevLogLevel === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = prevLogLevel;
    }

    const joined = capturedStdout.join('');
    expect(joined).toContain('"statusCode":200');
    expect(joined).toContain('"provider":"groq"');
    expect(joined).toContain('"upstreamStatus":503');
    expect(joined).not.toContain(VALID_KEY);
    expect(joined).not.toContain('nvapi-SUPERSECRETUPSTREAMKEY123456');
    expect(joined).not.toContain('gsk_SUPERSECRETGROQKEY1234567890');
    expect(joined).not.toContain('SECRET_PROMPT_DO_NOT_LOG_12345');
  });
});

describe('Milestone A: Clean fallback_chain & breaker reporting', () => {
  it('deduplicates consecutive identical chaos skips on multi-model providers', async () => {
    const nvUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'n', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'nv' }, finish_reason: 'stop' }] }));
    });
    const groqUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'g', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'groq' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });

    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'makid', keyHmac: VALID_HMAC, teamId: 't-fb', revokedAt: null });
    const tracePublisher = new InMemoryTracePublisher();
    const router = new Router({
      providers: loadProviders({ nvidia: nvUrl, groq: groqUrl }),
      env: { NVIDIA_API_KEY: 'nv-k', GROQ_API_KEY: 'gq-k' },
    });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router,
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
      tracePublisher,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${VALID_KEY}`,
          'X-Tomato-Chaos': 'fail-provider=nvidia',
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(res.status).toBe(200);
      const chain = JSON.parse(res.headers.get('x-tomato-fallback-chain') ?? '[]') as Array<{ provider: string; reason: string; chaos?: boolean }>;
      expect(chain).toEqual([
        { provider: 'nvidia', reason: 'chaos_injected', chaos: true },
        { provider: 'groq', reason: 'http_200' },
      ]);
      expect(tracePublisher.events.at(-1)?.fallback_chain).toEqual(['nvidia', 'groq']);
    } finally {
      await app.close();
    }
  });

  it('CircuitBreaker.getSnapshotFor, /metrics, and /healthz report idle active providers as closed (0) + configured_providers', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const snap = breaker.getSnapshotFor(['nvidia', 'gemini', 'groq', 'openrouter']);
    expect(snap.map((s) => [s.id, s.state, s.failures])).toEqual([
      ['nvidia', 'closed', 0],
      ['gemini', 'closed', 0],
      ['groq', 'closed', 0],
      ['openrouter', 'closed', 0],
    ]);

    const keyStore = new InMemoryKeyStore();
    const router = new Router({
      providers: loadProviders({
        nvidia: 'http://127.0.0.1:1',
        gemini: 'http://127.0.0.1:2',
        groq: 'http://127.0.0.1:3',
        openrouter: 'http://127.0.0.1:4',
      }),
      env: {
        NVIDIA_API_KEY: 'nv-k',
        GEMINI_API_KEY: 'gm-k',
        GROQ_API_KEY: 'gq-k',
        OPENROUTER_API_KEY: 'or-k',
      },
    });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router,
      breaker,
      enableChaosHeader: true,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const metricsRes = await fetch(`${addr}/metrics`);
      expect(metricsRes.status).toBe(200);
      const metricsText = await metricsRes.text();
      expect(metricsText).toContain('kavrail_breaker_state{provider="nvidia"} 0');
      expect(metricsText).toContain('kavrail_breaker_state{provider="gemini"} 0');
      expect(metricsText).toContain('kavrail_breaker_state{provider="groq"} 0');
      expect(metricsText).toContain('kavrail_breaker_state{provider="openrouter"} 0');

      const healthRes = await fetch(`${addr}/healthz`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        configured_providers: string[];
        providers: Array<{ id: string; state: string }>;
      };
      expect(health.configured_providers).toEqual(['nvidia', 'groq', 'openrouter', 'gemini']);
      expect(health.providers.map((p) => p.id)).toEqual(['nvidia', 'groq', 'openrouter', 'gemini']);
      expect(health.providers.every((p) => p.state === 'closed')).toBe(true);
    } finally {
      await app.close();
    }
  });
});

describe('Milestone A: SSE overlap boundary & ordering fix', () => {
  it('redacts secret split across penultimate chunk + final finish_reason chunk in exact order', async () => {
    const sseUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ id: 's1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { content: 'key nvapi-FAKE1234' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 's1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { content: '567890ABCDEFGHIJ end' }, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'makid', keyHmac: VALID_HMAC, teamId: 't-sse-1', revokedAt: null });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router: new Router({ providers: loadProviders({ 'mock-fast': sseUrl }) }),
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain('nvapi-FAKE');
      expect(raw).not.toContain('567890ABCDEFGHIJ');

      const events = parseSseDataEvents(raw);
      const jsonChunks = events.filter((e): e is Record<string, unknown> => e !== '[DONE]');
      const contents = jsonChunks.map((c) => {
        const ch = (c.choices as Array<{ delta?: { content?: string } }>)[0];
        return ch?.delta?.content ?? '';
      }).join('');
      expect(contents).toBe('key [REDACTED_SECRET] end');
      const lastChunk = jsonChunks.at(-1) as { choices: Array<{ finish_reason: string | null }> };
      expect(lastChunk.choices[0]?.finish_reason).toBe('stop');
    } finally {
      await app.close();
    }
  });

  it('redacts secret split across buffered text + tool_calls chunk and preserves ordering', async () => {
    const sseUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ id: 's2', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { content: 'use gsk_FAKE1234' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: 's2',
        object: 'chat.completion.chunk',
        model: 'mock',
        choices: [{
          index: 0,
          delta: {
            content: '567890ABCDEFGHIJ ',
            tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'run', arguments: '{"tok":"nvapi-TOOLSECRET1234567890"}' } }],
          },
          finish_reason: null,
        }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 's2', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'makid', keyHmac: VALID_HMAC, teamId: 't-sse-2', revokedAt: null });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router: new Router({ providers: loadProviders({ 'mock-fast': sseUrl }) }),
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain('gsk_FAKE');
      expect(raw).not.toContain('nvapi-TOOLSECRET');

      const events = parseSseDataEvents(raw);
      const jsonChunks = events.filter((e): e is Record<string, unknown> => e !== '[DONE]');
      const contents = jsonChunks.map((c) => {
        const ch = (c.choices as Array<{ delta?: { content?: string } }>)[0];
        return ch?.delta?.content ?? '';
      }).join('');
      expect(contents).toBe('use [REDACTED_SECRET] ');
      const toolChunk = jsonChunks.find((c) => Boolean((c.choices as Array<{ delta?: { tool_calls?: unknown } }>)[0]?.delta?.tool_calls));
      expect(toolChunk).toBeDefined();
      expect(JSON.stringify(toolChunk)).toContain('[REDACTED_SECRET]');
    } finally {
      await app.close();
    }
  });

  it('flushes buffered overlap text BEFORE tool_calls chunk when tool_calls chunk has empty content', async () => {
    const sseUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ id: 's3', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { content: 'Checking order ' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: 's3',
        object: 'chat.completion.chunk',
        model: 'mock',
        choices: [{
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: 'call_2', type: 'function', function: { name: 'get_order', arguments: '{"id":"ORD-1"}' } }],
          },
          finish_reason: null,
        }],
      })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'makid', keyHmac: VALID_HMAC, teamId: 't-sse-3', revokedAt: null });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router: new Router({ providers: loadProviders({ 'mock-fast': sseUrl }) }),
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(res.status).toBe(200);
      const events = parseSseDataEvents(await res.text()).filter((e): e is Record<string, unknown> => e !== '[DONE]');
      expect(events.length).toBeGreaterThanOrEqual(2);
      const firstChoice = (events[0]!.choices as Array<{ delta?: { content?: string; tool_calls?: unknown } }>)[0];
      const secondChoice = (events[1]!.choices as Array<{ delta?: { content?: string; tool_calls?: unknown } }>)[0];
      expect(firstChoice?.delta?.content).toBe('Checking order ');
      expect(secondChoice?.delta?.tool_calls).toBeDefined();
    } finally {
      await app.close();
    }
  });
});
