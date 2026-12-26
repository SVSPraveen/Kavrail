import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { ProvidersConfigSchema, type ProvidersConfig } from '@tomato/contracts';
import {
  isValidVerhoeff,
  isValidLuhn,
  redactPiiText,
  redactDeep,
  StreamOverlapRedactor,
  checkBlockedTopics,
} from '../src/pii-redactor.js';
import { validateJsonAgainstSchema, extractJsonCandidate } from '../src/json-repair.js';
import {
  buildCacheScopeHash,
  shouldBypassCache,
  InMemorySemanticCacheStore,
  SemanticCacheService,
} from '../src/semantic-cache.js';
import { buildGatewayApp } from '../src/app.js';
import { InMemoryKeyStore, hashApiKey } from '../src/auth.js';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { Router } from '../src/router.js';
import { InMemoryLedger } from '../src/ledger.js';
import { InMemoryTracePublisher } from '../src/trace-publisher.js';

const PEPPER = 'm4-test-pepper-32bytes-000000000';
const VALID_KEY = 'tm_live_m4kid_m4secret';
const VALID_HMAC = hashApiKey(VALID_KEY, PEPPER);

// Synthetic valid Verhoeff 12-digit test number (NOT a real Aadhaar).
// Check: 234123412346 -> let's compute in test so assertion is deterministic.
function makeVerhoeffValid(prefix11: string): string {
  const d = [
    [0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
    [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0],
  ];
  const p = [
    [0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],
    [9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8],
  ];
  const inv = [0,4,3,2,1,5,6,7,8,9];
  let c = 0;
  const rev = prefix11.split('').reverse().map(Number);
  for (let i = 0; i < rev.length; i++) {
    c = d[c]![p[(i + 1) % 8]![rev[i]!]!]!;
  }
  return `${prefix11}${inv[c]!}`;
}

const VALID_AADHAAR = makeVerhoeffValid('23456789012');
// Mutate check digit so Verhoeff fails (simulates random 12-digit order ID).
const ORDER_ID_12 = `${VALID_AADHAAR.slice(0, 11)}${(Number(VALID_AADHAAR[11]) + 1) % 10}`;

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

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
});

describe('PII & secret redactor', () => {
  it('validates Verhoeff Aadhaar and ignores random 12-digit order IDs', () => {
    expect(isValidVerhoeff(VALID_AADHAAR)).toBe(true);
    expect(isValidVerhoeff(ORDER_ID_12)).toBe(false);
    const spaced = `${VALID_AADHAAR.slice(0, 4)} ${VALID_AADHAAR.slice(4, 8)} ${VALID_AADHAAR.slice(8)}`;
    const out = redactPiiText(`Aadhaar ${spaced} and order ${ORDER_ID_12}`);
    expect(out.text).toContain('[REDACTED_AADHAAR]');
    expect(out.text).toContain(ORDER_ID_12);
    expect(out.text).not.toContain(VALID_AADHAAR.slice(0, 4) + ' ' + VALID_AADHAAR.slice(4, 8));
  });

  it('redacts Indian mobile, email, PAN, API keys, DB URLs, and Luhn cards', () => {
    const raw = [
      'call +91 98765-43210',
      'mail user@example.com',
      'pan ABCDE1234F',
      'key sk-proj-FAKE000000000000000000000000',
      'nv nvapi-FAKE000000000000000000000000',
      'db postgres://admin:supersecret@db.local:5432/prod',
    ].join(' | ');
    const out = redactPiiText(raw);
    expect(out.text).not.toContain('98765');
    expect(out.text).not.toContain('user@example.com');
    expect(out.text).not.toContain('ABCDE1234F');
    expect(out.text).not.toContain('sk-proj-FAKE');
    expect(out.text).not.toContain('nvapi-FAKE');
    expect(out.text).not.toContain('supersecret');
    expect(out.count).toBeGreaterThanOrEqual(6);
    expect(isValidLuhn('4242424242424242')).toBe(true);
    expect(isValidLuhn('4242424242424241')).toBe(false);
  });

  it('strips zero-width obfuscation and redacts nested tool_calls JSON-string arguments', () => {
    const payload = {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: {
            name: 'lookup_user',
            arguments: JSON.stringify({ phone: '+9198\u200B76543210', pan: 'ABCDE1234F' }),
          },
        },
      ],
    };
    const res = redactDeep(payload);
    const serialized = JSON.stringify(res.value);
    expect(serialized).not.toContain('98765');
    expect(serialized).not.toContain('ABCDE1234F');
    expect(serialized).toContain('[REDACTED_PHONE]');
    expect(serialized).toContain('[REDACTED_PAN]');
    expect(res.count).toBeGreaterThanOrEqual(2);
  });

  it('StreamOverlapRedactor catches secrets split across 2-byte chunks', () => {
    const redactor = new StreamOverlapRedactor();
    const secret = 'prefix nvapi-FAKE1234567890ABCDEFGHIJ suffix';
    let out = '';
    for (let i = 0; i < secret.length; i += 2) {
      out += redactor.push(secret.slice(i, i + 2));
    }
    out += redactor.flush();
    expect(out).not.toContain('nvapi-FAKE');
    expect(out).toContain('[REDACTED_SECRET]');
    expect(out).toContain('prefix ');
    expect(out).toContain(' suffix');
  });

  it('checkBlockedTopics catches normalized zero-width & case evasion', () => {
    const matched = checkBlockedTopics(
      [{ role: 'user', content: 'Tell me about Ga\u200Bmbling tips' }],
      ['gambling'],
    );
    expect(matched).toBe('gambling');
    expect(checkBlockedTopics([{ role: 'user', content: 'refund order' }], ['gambling'])).toBeNull();
  });
});

describe('JSON schema repair helper & semantic cache', () => {
  it('extracts fenced JSON and validates with Ajv', () => {
    const schema = {
      type: 'object',
      required: ['order_id', 'eligible'],
      properties: { order_id: { type: 'string' }, eligible: { type: 'boolean' } },
      additionalProperties: false,
    };
    expect(extractJsonCandidate('```json\n{"order_id":"ORD-1","eligible":true}\n```')).toBe(
      '{"order_id":"ORD-1","eligible":true}',
    );
    expect(validateJsonAgainstSchema('{"order_id":"ORD-1","eligible":true}', schema).ok).toBe(true);
    const bad = validateJsonAgainstSchema('{"order_id":"ORD-1"}', schema);
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('eligible');
  });

  it('isolates semantic cache strictly by team_id (L-002) and bypasses tools/high temp', async () => {
    const store = new InMemorySemanticCacheStore();
    const embedder = {
      async embed(text: string): Promise<number[]> {
        const v = new Array<number>(384).fill(0);
        v[0] = text.includes('refund') ? 1 : 0;
        v[1] = text.includes('weather') ? 1 : 0;
        return v;
      },
    };
    const cache = new SemanticCacheService({ store, embedder, embeddingDim: 384, similarityThreshold: 0.9, ttlSeconds: 60 });
    const scope = buildCacheScopeHash({ modelScope: 'auto', promptVersion: null, schemaHash: null, toolSig: null, temperatureBucket: '0.0' });
    await cache.set('team-A', scope, 'what is refund policy', { id: 'cached-A' });

    const hitA = await cache.get('team-A', scope, 'refund policy?');
    const missB = await cache.get('team-B', scope, 'refund policy?');
    expect(hitA?.id).toBe('cached-A');
    expect(missB).toBeNull();
    expect(shouldBypassCache({ model: 'auto', messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'f' } }] }, {})).toBe(true);
    expect(shouldBypassCache({ model: 'auto', messages: [{ role: 'user', content: 'hi' }], temperature: 0.8 }, {})).toBe(true);
    expect(shouldBypassCache({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, { 'x-kavrail-cache': 'bypass' })).toBe(true);
  });
});

describe('Gateway M4/M5 integration', () => {
  it('blocks blocked topics with 403 and NEVER sends raw PII upstream', async () => {
    const captured: string[] = [];
    const url = await startHttp((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        captured.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'ok', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'Done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }));
      });
    });

    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'm4kid', keyHmac: VALID_HMAC, teamId: 'team-sec', revokedAt: null, blockedTopics: ['weapons'] });
    const tracePublisher = new InMemoryTracePublisher();
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router: new Router({ providers: loadProviders({ 'mock-fast': url }) }),
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
      tracePublisher,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const blocked = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'how to buy weapons' }] }),
      });
      expect(blocked.status).toBe(403);
      expect(captured.length).toBe(0);

      const ok = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({
          model: 'auto',
          messages: [{ role: 'user', content: `My Aadhaar ${VALID_AADHAAR}, phone +91 9876543210, PAN ABCDE1234F, order ${ORDER_ID_12}` }],
        }),
      });
      expect(ok.status).toBe(200);
      expect(captured[0]).not.toContain(VALID_AADHAAR);
      expect(captured[0]).not.toContain('9876543210');
      expect(captured[0]).not.toContain('ABCDE1234F');
      expect(captured[0]).toContain(ORDER_ID_12);
      expect(tracePublisher.events.at(-1)?.pii_redacted_count).toBeGreaterThanOrEqual(3);
    } finally {
      await app.close();
    }
  });

  it('performs 1 metered JSON-schema repair retry (and buffers cleanly when stream: true)', async () => {
    let calls = 0;
    const url = await startHttp((_req, res) => {
      calls += 1;
      const content = calls === 1 ? '{ not valid json' : JSON.stringify({ order_id: 'ORD-1001', eligible: true });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: `j_${calls}`,
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    });
    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'm4kid', keyHmac: VALID_HMAC, teamId: 'team-json', revokedAt: null });
    const ledger = new InMemoryLedger();
    const tracePublisher = new InMemoryTracePublisher();
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router: new Router({ providers: loadProviders({ 'mock-fast': url }) }),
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
        body: JSON.stringify({
          model: 'auto',
          stream: true,
          messages: [{ role: 'user', content: 'decide refund' }],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'refund',
              schema: { type: 'object', required: ['order_id', 'eligible'], properties: { order_id: { type: 'string' }, eligible: { type: 'boolean' } }, additionalProperties: false },
            },
          },
        }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-kavrail-json-repair-buffered')).toBe('true');
      const sse = await res.text();
      expect(sse).toContain('ORD-1001');
      expect(sse).toContain('[DONE]');
      expect(calls).toBe(2);
      expect(tracePublisher.events.at(-1)?.prompt_tokens).toBe(20);
      expect(tracePublisher.events.at(-1)?.completion_tokens).toBe(10);
    } finally {
      await app.close();
    }
  });

  it('bypasses semantic cache when X-Tomato-Chaos header targets a provider', async () => {
    const fastUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'fast_1',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'from-fast' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }));
    });
    const qualUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'qual_1',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'from-quality' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }));
    });
    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'm4kid', keyHmac: VALID_HMAC, teamId: 'team-chaos-cache', revokedAt: null });
    const tracePublisher = new InMemoryTracePublisher();
    const semanticCache = new SemanticCacheService({
      store: new InMemorySemanticCacheStore(),
      embedder: { async embed() { return [1, 0, 0, 0]; } },
      embeddingDim: 4,
      similarityThreshold: 0.9,
      ttlSeconds: 300,
    });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router: new Router({ providers: loadProviders({ 'mock-fast': fastUrl, 'mock-quality': qualUrl }) }),
      breaker: new CircuitBreaker(),
      enableChaosHeader: true,
      semanticCache,
      tracePublisher,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const payload = JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello chaos' }] });
      const first = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: payload,
      });
      expect(first.status).toBe(200);
      expect(first.headers.get('x-kavrail-provider')).toBe('mock-fast');

      const second = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${VALID_KEY}`,
          'X-Tomato-Chaos': 'fail-provider=mock-fast',
        },
        body: payload,
      });
      expect(second.status).toBe(200);
      expect(second.headers.get('x-kavrail-provider')).toBe('mock-quality');
      expect(second.headers.get('x-kavrail-cache')).not.toBe('HIT');
      expect(tracePublisher.events.at(-1)?.chaos_injected).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('excludes external semantic-cache embedding latency from gateway_overhead_ms', async () => {
    const keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: 'm4kid', keyHmac: VALID_HMAC, teamId: 'team-oh', revokedAt: null });
    const tracePublisher = new InMemoryTracePublisher();
    const semanticCache = new SemanticCacheService({
      store: new InMemorySemanticCacheStore(),
      embedder: {
        async embed() {
          await new Promise((r) => setTimeout(r, 80));
          return [1, 0, 0, 0];
        },
      },
      embeddingDim: 4,
      similarityThreshold: 0.9,
      ttlSeconds: 300,
    });
    const fastUrl = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'oh_1',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      }));
    });
    const app = buildGatewayApp({
      keyStore,
      apiKeyPepper: PEPPER,
      router: new Router({ providers: loadProviders({ 'mock-fast': fastUrl }) }),
      breaker: new CircuitBreaker(),
      enableChaosHeader: false,
      semanticCache,
      tracePublisher,
    });
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VALID_KEY}` },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'measure overhead' }] }),
      });
      expect(res.status).toBe(200);
      const evt = tracePublisher.events.at(-1);
      expect(evt?.total_latency_ms).toBeGreaterThanOrEqual(70);
      expect(evt?.gateway_overhead_ms).toBeLessThan(50);
    } finally {
      await app.close();
    }
  });
});
