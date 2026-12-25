import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { ProvidersConfigSchema, type ProvidersConfig } from '@tomato/contracts';
import { buildGatewayApp } from '../src/app.js';
import { InMemoryKeyStore, hashApiKey } from '../src/auth.js';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { Router } from '../src/router.js';
import { StreamOverlapRedactor, isValidVerhoeff } from '../src/pii-redactor.js';

const PEPPER = 'gate2-challenger-pepper-32bytes-000';
const VALID_KEY = 'tm_live_g2kid_g2secret';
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

function makeVerhoeffValid(prefix11: string): string {
  const d = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
    [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
    [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
  ];
  const p = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
    [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
    [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
  ];
  const inv = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
  let c = 0;
  const rev = prefix11.split('').reverse().map(Number);
  for (let i = 0; i < rev.length; i++) {
    c = d[c]![p[(i + 1) % 8]![rev[i]!]!]!;
  }
  return `${prefix11}${inv[c]!}`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
});

describe('Gate 2 Challenger: Router.resolveCandidates() edge cases', () => {
  const baseEnv = {
    NVIDIA_API_KEY: 'nv',
    GEMINI_API_KEY: 'gm',
    GROQ_API_KEY: 'gq',
    OPENROUTER_API_KEY: 'or',
  };

  it('handles GEMINI_MODEL=gemini-3.5-flash, custom override, empty string, and tools/stream filtering', () => {
    const rFlash = new Router({ env: { ...baseEnv, GEMINI_MODEL: 'gemini-3.5-flash' } });
    expect(rFlash.resolveCandidates({ model: 'auto' }, 'cheapest', ['gemini']).map((c) => c.model)).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.8-flash',
    ]);
    expect(rFlash.resolveCandidates({ model: 'auto' }, 'best_quality', ['gemini']).map((c) => c.model)).toEqual([
      'gemini-3.8-flash',
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite',
    ]);

    const rCustom = new Router({ env: { ...baseEnv, GEMINI_MODEL: 'gemini-custom-test' } });
    expect(rCustom.resolveCandidates({ model: 'auto' }, 'cheapest', ['gemini']).map((c) => c.model)).toEqual([
      'gemini-custom-test',
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.8-flash',
    ]);

    const rEmpty = new Router({ env: { ...baseEnv, GEMINI_MODEL: '' } });
    expect(rEmpty.resolveCandidates({ model: 'auto' }, 'cheapest', ['gemini']).map((c) => c.model)).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-3.8-flash',
    ]);

    const base = JSON.parse(
      readFileSync(new URL('../../../config/providers.json', import.meta.url), 'utf8'),
    ) as ProvidersConfig;
    const customProviders = ProvidersConfigSchema.parse(base).map((p) => {
      if (p.id !== 'gemini') return p;
      return {
        ...p,
        models: [
          {
            id: 'gemini-no-tools',
            input_micro_inr_per_1m: 100,
            output_micro_inr_per_1m: 100,
            quality_rank: 5,
            latency_rank_ms: 200,
            supports_tools: false,
            supports_stream: false,
          },
          {
            id: 'gemini-with-tools',
            input_micro_inr_per_1m: 200,
            output_micro_inr_per_1m: 200,
            quality_rank: 8,
            latency_rank_ms: 400,
            supports_tools: true,
            supports_stream: true,
          },
        ],
      };
    });
    const rFiltered = new Router({
      providers: customProviders,
      env: { GEMINI_API_KEY: 'gm', GEMINI_MODEL: 'gemini-with-tools' },
    });
    expect(
      rFiltered
        .resolveCandidates({ model: 'auto', tools: [{ type: 'function' }], stream: true }, 'cheapest', ['gemini'])
        .map((c) => c.model),
    ).toEqual(['gemini-with-tools']);
  });

  it('ignores whitespace-only GEMINI_MODEL env override instead of emitting blank model id', () => {
    const rWs = new Router({ env: { ...baseEnv, GEMINI_MODEL: '   ' } });
    const models = rWs.resolveCandidates({ model: 'auto' }, 'cheapest', ['gemini']).map((c) => c.model);
    expect(models.every((m) => m.trim().length > 0)).toBe(true);
    expect(models).toEqual(['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash']);
  });

  it('routes "auto" and "totally-unknown-model" identically across cheapest, fastest, and best_quality', () => {
    const r = new Router({ env: baseEnv });
    for (const policy of ['cheapest', 'fastest', 'best_quality'] as const) {
      const autoList = r.resolveCandidates({ model: 'auto' }, policy).map((c) => `${c.provider}:${c.model}`);
      const unknownList = r
        .resolveCandidates({ model: 'totally-unknown-model' }, policy)
        .map((c) => `${c.provider}:${c.model}`);
      expect(unknownList).toEqual(autoList);
      expect(autoList.length).toBe(7);
    }
  });
});

describe('Gate 2 Challenger: StreamOverlapRedactor & SSE boundary/ordering probes', () => {
  it('redacts sk-or, gsk_, nvapi-, AIza, phone, Aadhaar, and PAN split at every byte offset on short buffers', () => {
    const aadhaarDigits = makeVerhoeffValid('23456789012');
    expect(isValidVerhoeff(aadhaarDigits)).toBe(true);
    const aadhaarSpaced = `${aadhaarDigits.slice(0, 4)} ${aadhaarDigits.slice(4, 8)} ${aadhaarDigits.slice(8)}`;

    const secrets = [
      `${'sk-or'}-v1-${'0123456789abcdef'.repeat(4)}`,
      'gsk_0123456789abcdef0123456789abcdef0123456789abcdef0123',
      'nvapi-0123456789abcdef0123456789abcdef0123456789abcdef',
      'AIzaSyDummyKey0123456789abcdef012345678',
      '+91 9876543210',
      aadhaarSpaced,
      'ABCDE1234F',
    ];

    for (const sec of secrets) {
      for (let split = 1; split < sec.length; split++) {
        const red = new StreamOverlapRedactor(512);
        const out = red.push(`prefix ${sec.slice(0, split)}`) + red.push(`${sec.slice(split)} suffix`) + red.flush();
        expect(out).not.toContain(sec);
        expect(out).not.toContain(sec.slice(-6));
      }
    }
  });

  it('does NOT leak secret suffix when >512 chars precede a secret split mid-token across push() calls', () => {
    const secrets = [
      `${'sk-or'}-v1-${'0123456789abcdef'.repeat(4)}`,
      'gsk_0123456789abcdef0123456789abcdef0123456789abcdef0123',
      'nvapi-0123456789abcdef0123456789abcdef0123456789abcdef',
      'AIzaSyDummyKey0123456789abcdef012345678',
    ];
    const prefix = 'A'.repeat(505) + ' ';
    const split = 25;
    for (const sec of secrets) {
      const red = new StreamOverlapRedactor(512);
      const out = red.push(prefix + sec.slice(0, split)) + red.push(sec.slice(split) + ' end') + red.flush();
      expect(out).not.toContain(sec.slice(split));
      expect(out).toContain('[REDACTED_SECRET]');
    }
  });

  it('redacts secrets split across reasoning_content SSE delta chunks', async () => {
    const sseUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(
        `data: ${JSON.stringify({ id: 'r1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { reasoning_content: 'Key is sk-or-v1-123456' }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: 'r1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { reasoning_content: '7890abcdef1234567890 done' }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: 'r1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const ks = new InMemoryKeyStore();
    ks.add({ kid: 'g2kid', keyHmac: VALID_HMAC, teamId: 't-rc-split', revokedAt: null });
    const app = buildGatewayApp({
      keyStore: ks,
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
      const raw = await res.text();
      expect(raw).not.toContain('sk-or-v1-123456');
      expect(raw).not.toContain('7890abcdef1234567890');
      expect(raw).toContain('[REDACTED_SECRET]');
    } finally {
      await app.close();
    }
  });

  it('redacts secrets split across tool_calls delta argument chunks', async () => {
    const sseUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(
        `data: ${JSON.stringify({ id: 't1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'f', arguments: '{"tok":"nvapi-123456' } }] }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: 't1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '7890abcdef1234567890"}' } }] }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: 't1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const ks = new InMemoryKeyStore();
    ks.add({ kid: 'g2kid', keyHmac: VALID_HMAC, teamId: 't-tc-split', revokedAt: null });
    const app = buildGatewayApp({
      keyStore: ks,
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
      const raw = await res.text();
      expect(raw).not.toContain('nvapi-123456');
      expect(raw).not.toContain('7890abcdef1234567890');
      expect(raw).toContain('[REDACTED_SECRET]');
    } finally {
      await app.close();
    }
  });

  it('preserves reasoning_content when paired with short content buffered in overlap', async () => {
    const sseUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(
        `data: ${JSON.stringify({ id: 'rc1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { reasoning_content: 'THINKING_MUST_NOT_DROP', content: 'hi' }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: 'rc1', object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta: { content: ' there' }, finish_reason: 'stop' }] })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const ks = new InMemoryKeyStore();
    ks.add({ kid: 'g2kid', keyHmac: VALID_HMAC, teamId: 't-rc-drop', revokedAt: null });
    const app = buildGatewayApp({
      keyStore: ks,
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
      const raw = await res.text();
      expect(raw).toContain('THINKING_MUST_NOT_DROP');
    } finally {
      await app.close();
    }
  });
});

describe('Gate 2 Challenger: X-Tomato-Chaos & X-Kavrail-Chaos isolation', () => {
  it('single and multi-provider chaos headers never trip global circuit breaker or consume half_open probes', async () => {
    let now = 1_000_000;
    const breaker = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 5_000, now: () => now });
    const nvUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'nv', choices: [{ message: { role: 'assistant', content: 'nv' }, finish_reason: 'stop' }] }));
    });
    const gqUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'gq', choices: [{ message: { role: 'assistant', content: 'gq' }, finish_reason: 'stop' }] }));
    });
    const orUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'or', choices: [{ message: { role: 'assistant', content: 'or' }, finish_reason: 'stop' }] }));
    });

    const ks = new InMemoryKeyStore();
    ks.add({ kid: 'g2kid', keyHmac: VALID_HMAC, teamId: 't-chaos', revokedAt: null });
    const app = buildGatewayApp({
      keyStore: ks,
      apiKeyPepper: PEPPER,
      router: new Router({
        providers: loadProviders({ nvidia: nvUrl, groq: gqUrl, openrouter: orUrl }),
        env: { NVIDIA_API_KEY: 'nv', GROQ_API_KEY: 'gq', OPENROUTER_API_KEY: 'or' },
      }),
      breaker,
      enableChaosHeader: true,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      for (let i = 0; i < 4; i++) {
        const r = await fetch(`${addr}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${VALID_KEY}`,
            'X-Tomato-Chaos': 'fail-provider=nvidia',
          },
          body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
        });
        expect(r.status).toBe(200);
        expect(r.headers.get('x-tomato-provider')).toBe('groq');
      }
      for (let i = 0; i < 4; i++) {
        const r = await fetch(`${addr}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${VALID_KEY}`,
            'X-Kavrail-Chaos': 'fail-provider=nvidia,groq',
          },
          body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
        });
        expect(r.status).toBe(200);
        expect(r.headers.get('x-kavrail-provider')).toBe('openrouter');
      }
      expect(breaker.getSnapshotFor(['nvidia', 'groq', 'openrouter']).every((s) => s.state === 'closed' && s.failures === 0)).toBe(true);

      // Even if nvidia was open past cooldown, chaos skip must not consume its half_open probe.
      breaker.recordFailure('nvidia');
      breaker.recordFailure('nvidia');
      now = 1_010_000;
      const rChaos = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${VALID_KEY}`,
          'X-Tomato-Chaos': 'fail-provider=nvidia',
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(rChaos.status).toBe(200);
      expect(rChaos.headers.get('x-tomato-provider')).toBe('groq');

      const rProbe = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(rProbe.status).toBe(200);
      expect(rProbe.headers.get('x-tomato-provider')).toBe('nvidia');
      expect(breaker.getSnapshotFor(['nvidia'])[0]?.state).toBe('closed');
    } finally {
      await app.close();
    }
  });
});
