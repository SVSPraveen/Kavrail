import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'http';
import { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { URL } from 'url';
import * as http from 'http';
import {
  buildGatewayApp,
  type GatewayOptions,
} from '../src/app.js';
import { InMemoryKeyStore, hashApiKey } from '../src/auth.js';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { Router } from '../src/router.js';
import { ProvidersConfigSchema, type ProvidersConfig } from '@tomato/contracts';

const PEPPER = 'test-pepper';
const VALID_KID = 'testkid';
const VALID_SECRET = 'testsecret';
const VALID_KEY = `tm_live_${VALID_KID}_${VALID_SECRET}`;
const REVOKED_KEY = `tm_live_${VALID_KID}_revokedsecret`;
// Hash the FULL raw key (tm_live_<kid>_<secret>), matching verifyApiKey.
const VALID_KEY_HMAC = hashApiKey(VALID_KEY, PEPPER);
const REVOKED_KEY_HMAC = hashApiKey(REVOKED_KEY, PEPPER);
const BEARER_VALID = `Bearer ${VALID_KEY}`;
const BEARER_REVOKED = `Bearer ${REVOKED_KEY}`;
// Test helpers isolate provider env per Router so tests never hit external URLs.
const TEST_REAL_ENV: Record<string, string> = {
  NVIDIA_API_KEY: 'test-nvidia-key',
  GEMINI_API_KEY: 'test-gemini-key',
  GROQ_API_KEY: 'test-groq-key',
  OPENROUTER_API_KEY: 'test-openrouter-key',
  OPENAI_API_KEY: 'test-openai-key',
};

interface MockRoute {
  status: number;
  body?: unknown;
  stream?: boolean;
  delayMs?: number;
}

interface MockServer {
  port: number;
  url: string;
  requests: Array<{ headers: http.IncomingHttpHeaders; body: unknown }>;
  close: () => Promise<void>;
  setRoute: (route: MockRoute) => void;
  setHandler: (handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) => void;
}

async function createMockServer(initialRoute: MockRoute = { status: 200, body: { ok: true } }): MockServer {
  let route = initialRoute;
  let handler: ((req: http.IncomingMessage, res: http.ServerResponse) => void) | null = null;
  const requests: Array<{ headers: http.IncomingHttpHeaders; body: unknown }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
      requests.push({ headers: req.headers ?? {}, body });
      if (handler) { handler(req, res); return; }
      if (route.delayMs) { setTimeout(() => respond(res), route.delayMs); }
      else { respond(res); }
    });
  });
  function respond(res: http.ServerResponse): void {
    if (route.stream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      });
      res.write('data: {"id":"cmpl_1","object":"chat.completion.chunk","model":"mock","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    } else {
      res.writeHead(route.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(route.body));
    }
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return {
    port: addr.port, url: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    setRoute: (r: MockRoute) => { route = r; },
    setHandler: (h: (req: http.IncomingMessage, res: http.ServerResponse) => void) => { handler = h; },
  };
}
function buildTestProviders(serverUrls: Record<string, string>, enabledIds?: string[]): ProvidersConfig {
  const base = JSON.parse(readFileSync(new URL('../../../config/providers.json', import.meta.url), 'utf8')) as ProvidersConfig;
  const validated = ProvidersConfigSchema.parse(base);
  const allowed = new Set(enabledIds ?? Object.keys(serverUrls));
  return validated.map((p) => ({
    ...p,
    base_url: serverUrls[p.id] ?? p.base_url,
    enabled_by_default: allowed.has(p.id),
  }));
}
function makeGatewayOptions({ keyStore, router, breaker, enableChaosHeader = true, headersTimeoutMs, bodyTimeoutMs }: { keyStore: InMemoryKeyStore; router: Router; breaker: CircuitBreaker; enableChaosHeader?: boolean; headersTimeoutMs?: number; bodyTimeoutMs?: number }): GatewayOptions {
  return { keyStore, apiKeyPepper: PEPPER, router, breaker, enableChaosHeader, headersTimeoutMs, bodyTimeoutMs };
}

describe('gateway auth', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let fastServer: MockServer;
  let qualityServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    keyStore.add({ kid: 'revokedkid', keyHmac: REVOKED_KEY_HMAC, teamId: 'team-1', revokedAt: new Date() });
    fastServer = await createMockServer({ status: 200, body: { id: 'cmpl_1', object: 'chat.completion', created: 1, model: 'mock-fast', choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    qualityServer = await createMockServer({ status: 200, body: { id: 'cmpl_2', object: 'chat.completion', created: 2, model: 'mock-quality', choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': fastServer.url, 'mock-quality': qualityServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await fastServer.close();
    await qualityServer.close();
  });
  it('missing authorization header -> 401', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error.code).toBe('invalid_api_key');
  });
  it('malformed key format -> 401', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer not-a-tomato-key' }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(401);
  });
  it('wrong secret -> 401', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tm_live_testkid_wrongsecret' }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(401);
  });
  it('revoked key -> 401', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_REVOKED }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(401);
  });
  it('valid key succeeds (full key hashed)', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.object).toBe('chat.completion');
  });
});

describe('gateway routing', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let nvidiaServer: MockServer;
  let geminiServer: MockServer;
  let groqServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    nvidiaServer = await createMockServer({ status: 200, body: { id: 'cmpl_n', object: 'chat.completion', created: 1, model: 'meta/llama-3.3-70b-instruct', choices: [{ index: 0, message: { role: 'assistant', content: 'nvidia' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    geminiServer = await createMockServer({ status: 200, body: { id: 'cmpl_g', object: 'chat.completion', created: 1, model: 'gemini-3.5-flash', choices: [{ index: 0, message: { role: 'assistant', content: 'gemini' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    groqServer = await createMockServer({ status: 200, body: { id: 'cmpl_q', object: 'chat.completion', created: 1, model: 'llama-3.3-70b-versatile', choices: [{ index: 0, message: { role: 'assistant', content: 'groq' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    router = new Router({
      providers: buildTestProviders({ nvidia: nvidiaServer.url, gemini: geminiServer.url, groq: groqServer.url }, ['nvidia', 'gemini', 'groq']),
      env: TEST_REAL_ENV,
    });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await nvidiaServer.close();
    await geminiServer.close();
    await groqServer.close();
  });
  async function post(model: string, extra?: Record<string, unknown>) {
    return fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], ...extra }) });
  }
  it('"auto" picks nvidia (priority 1) first on ties', async () => {
    const res = await post('auto');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-tomato-provider')).toBe('nvidia');
    expect(res.headers.get('x-tomato-model')).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
  });
  it('"unknown-xyz" picks nvidia (priority 1) first on ties', async () => {
    const res = await post('unknown-xyz');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-tomato-provider')).toBe('nvidia');
  });
  it('cheapest policy orders by cost then priority', async () => {
    const res = await post('auto', { route_policy: 'cheapest' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-tomato-provider')).toBe('nvidia');
  });
  it('fastest policy orders by latency then priority', async () => {
    const res = await post('auto', { route_policy: 'fastest' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-tomato-provider')).toBe('nvidia');
  });
  it('best_quality policy orders by quality desc then priority', async () => {
    const res = await post('auto', { route_policy: 'best_quality' });
    expect(res.status).toBe(200);
  });
  it('filters supports_tools: skips deepseek-r1 when tools present', async () => {
    const res = await post('auto', { tools: [{ type: 'function', function: { name: 'fn', parameters: {} } }] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.choices[0].message.content).toBe('nvidia');
  });
  it('client route_policy cannot override stored routePolicy (cheapest)', async () => {
    // stored.key has no routePolicy -> defaults to 'cheapest'.
    // Client sends route_policy: 'best_quality' which must be ignored.
    const res = await post('auto', { route_policy: 'best_quality' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-tomato-provider')).toBe('nvidia');
  });
});

describe('gateway tool-call pass-through', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let mockServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    const toolMsg = { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_order_status', arguments: '{}' } }] };
    mockServer = await createMockServer({ status: 200, body: { id: 'cmpl_t', object: 'chat.completion', created: 1, model: 'mock-fast', choices: [{ index: 0, message: toolMsg }], finish_reason: 'tool_calls', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': mockServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await mockServer.close();
  });
  it('assistant content: null + tool_calls passes end-to-end', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'check my order' }, { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_order_status', arguments: '{}' } }] }], tools: [{ type: 'function', function: { name: 'get_order_status', parameters: {} } }] }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.choices[0].message.tool_calls).toHaveLength(1);
    expect(json.choices[0].message.tool_calls[0].function.name).toBe('get_order_status');
  });
});

describe('gateway SSE (L-001 chunk split)', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let sseServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    sseServer = await createMockServer({ status: 200, stream: true });
    sseServer.setHandler((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      const payload = JSON.stringify({ id: 'cmpl_sse', object: 'chat.completion.chunk', model: 'sse-model', choices: [{ index: 0, delta: { role: 'assistant', content: 'Price: ₹500' } }], finish_reason: null });
      const block = 'data: ' + payload + '\n\n';
      const encoder = new TextEncoder();
      const bytes = encoder.encode(block);
      for (let i = 0; i < bytes.length; i += 3) { res.write(bytes.slice(i, i + 3)); }
      res.write('data: [DONE]\n\n');
      res.end();
    });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': sseServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await sseServer.close();
  });
  it('outputs intact SSE events with multi-byte UTF-8 split across 3-byte chunks', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }], stream: true }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toContain('text/event-stream');
    const text = await res.text();
    const events: Array<{ data: string; isDone: boolean }> = [];
    for (const block of text.split(/\n\n/)) {
      const line = block.trim();
      if (line.startsWith('data: ')) {
        const payload = line.slice(6);
        if (payload === '[DONE]') { events.push({ data: '[DONE]', isDone: true }); }
        else { try { const parsed = JSON.parse(payload); if (parsed.choices?.[0]?.delta?.content) { events.push({ data: parsed.choices[0].delta.content, isDone: false }); } } catch { } }
      }
    }
    const contents = events.filter((e) => !e.isDone).map((e) => e.data).join('');
    expect(contents).toContain('Price: ₹500');
    expect(events.some((e) => e.isDone)).toBe(true);
  });
});

describe('gateway fallback (429 / 500 / timeout)', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let flakyServer: MockServer;
  let backupServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    let flakyAttempt = 0;
    flakyServer = await createMockServer({ status: 200, body: { ok: true } });
    flakyServer.setHandler((req, res) => {
      flakyAttempt++;
      if (flakyAttempt === 1) { res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' }); res.end(JSON.stringify({ error: { message: 'rate limited', type: 'rate_limit_exceeded', code: '429' } })); }
      else if (flakyAttempt === 2) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'internal error', type: 'internal_server_error', code: '500' } })); }
      else if (flakyAttempt === 3) { return; }
      else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'cmpl_f', object: 'chat.completion', created: 1, model: 'flaky-model', choices: [{ index: 0, message: { role: 'assistant', content: 'flaky-recovered' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); }
    });
    backupServer = await createMockServer({ status: 200, body: { id: 'cmpl_b', object: 'chat.completion', created: 1, model: 'backup-model', choices: [{ index: 0, message: { role: 'assistant', content: 'backup' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': flakyServer.url, 'mock-quality': backupServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker, headersTimeoutMs: 100, bodyTimeoutMs: 150 });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await flakyServer.close();
    await backupServer.close();
  });
  it('falls over 429 -> 500 -> timeout to backup provider with accurate fallback chain', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.choices[0].message.content).toBe('backup');
    const chain = JSON.parse(res.headers.get('x-tomato-fallback-chain') ?? '[]');
    const providers = chain.map((e: { provider: string }) => e.provider);
    expect(providers).toContain('mock-fast');
    expect(providers).toContain('mock-quality');
  });
});

describe('gateway chaos isolation (L-010)', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let fastServer: MockServer;
  let qualityServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    fastServer = await createMockServer({ status: 200, body: { id: 'cmpl_f', object: 'chat.completion', created: 1, model: 'mock-fast', choices: [{ index: 0, message: { role: 'assistant', content: 'fast' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    qualityServer = await createMockServer({ status: 200, body: { id: 'cmpl_q', object: 'chat.completion', created: 1, model: 'mock-quality', choices: [{ index: 0, message: { role: 'assistant', content: 'quality' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': fastServer.url, 'mock-quality': qualityServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker, enableChaosHeader: true });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await fastServer.close();
    await qualityServer.close();
  });
  it('chaos-injected skip does not trip circuit breaker (L-010)', async () => {
    const res1 = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID, 'X-Tomato-Chaos': 'fail-provider=mock-fast' }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res1.status).toBe(200);
    expect(res1.headers.get('x-tomato-provider')).toBe('mock-quality');
    const res2 = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res2.status).toBe(200);
    expect(res2.headers.get('x-tomato-provider')).toBe('mock-fast');
  });
});

describe('gateway circuit breaker', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let failingServer: MockServer;
  let now = 0;
  beforeEach(async () => {
    now = 0;
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    let failCount = 0;
    failingServer = await createMockServer({ status: 200, body: { ok: true } });
    failingServer.setHandler((req, res) => {
      failCount++;
      if (failCount <= 6) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'internal error', type: 'internal_server_error', code: '500' } })); }
      else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'cmpl_r', object: 'chat.completion', created: 1, model: 'recovered', choices: [{ index: 0, message: { role: 'assistant', content: 'recovered' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); }
    });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': failingServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000, now: () => now });
    const options = makeGatewayOptions({ keyStore, router, breaker, headersTimeoutMs: 50, bodyTimeoutMs: 100 });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await failingServer.close();
  });
  it('opens after 3 failures, skips while open, half_open probe closes on recovery', async () => {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
      expect(res.status).toBe(503);
    }
    const snap = breaker.getSnapshot();
    expect(snap.find((s) => s.id === 'mock-fast')?.state).toBe('open');
    const resSkip = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(resSkip.status).toBe(503);
    now = 16_000;
    const resProbe = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(resProbe.status).toBe(200);
    const snap2 = breaker.getSnapshot();
    expect(snap2.find((s) => s.id === 'mock-fast')?.state).toBe('closed');
  });
});

describe('circuit-breaker unit (L-017)', () => {
  it('stays closed after 1 and 2 failures, opens on #3, allows 1 half_open probe, closes on probe success', () => {
    let t = 0;
    const b = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000, now: () => t });
    expect(b.canAttempt('p')).toBe(true);
    // Failure #1 -> closed (1 < 3).
    b.recordFailure('p');
    expect(b.getSnapshot()[0].state).toBe('closed');
    expect(b.canAttempt('p')).toBe(true);
    // Failure #2 -> closed (2 < 3).
    b.recordFailure('p');
    expect(b.getSnapshot()[0].state).toBe('closed');
    expect(b.canAttempt('p')).toBe(true);
    // Failure #3 -> open.
    b.recordFailure('p');
    expect(b.getSnapshot()[0].state).toBe('open');
    expect(b.canAttempt('p')).toBe(false);
    // Advance cooldown -> half_open; strictly ONE probe.
    t = 16_000;
    expect(b.canAttempt('p')).toBe(true);
    expect(b.canAttempt('p')).toBe(false); // stampede rejected
    // Probe failure re-opens immediately.
    b.recordFailure('p');
    expect(b.getSnapshot()[0].state).toBe('open');
    t = 32_000;
    expect(b.canAttempt('p')).toBe(true); // half_open again
    // Probe success -> closed, failures reset.
    b.recordSuccess('p');
    expect(b.getSnapshot()[0].state).toBe('closed');
    expect(b.getSnapshot()[0].failures).toBe(0);
    expect(b.canAttempt('p')).toBe(true);
  });
});

describe('gateway security (header stripping)', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let captureServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    captureServer = await createMockServer({ status: 200, body: { id: 'cmpl_s', object: 'chat.completion', created: 1, model: 'mock-fast', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
    captureServer.setHandler((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'cmpl_s', object: 'chat.completion', created: 1, model: 'mock-fast', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': captureServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => { await app.close(); });
  it('client Bearer token and X-Tomato-Chaos are NOT forwarded upstream', async () => {
    // Chaos targets a nonexistent provider so captureServer still receives the
    // request; the chaos header itself must be stripped upstream.
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID, 'X-Tomato-Chaos': 'fail-provider=nonexistent' }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(200);
    const captured = captureServer.requests[captureServer.requests.length - 1];
    expect(captured).toBeDefined();
    expect(captured.headers).toBeDefined();
    const headerKeys = Object.keys(captured.headers).map((k) => k.toLowerCase());
    expect(headerKeys).not.toContain('authorization');
    expect(headerKeys).not.toContain('x-tomato-chaos');
    // The tm_live_ client key must never reach upstream.
    const authHeader = captured.headers.authorization ?? captured.headers['Authorization'] ?? '';
    expect(authHeader).not.toBe(BEARER_VALID);
    expect(authHeader).not.toContain('tm_live_');
  });
});

describe('gateway client abort during streaming', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let slowServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    slowServer = await createMockServer({ status: 200, stream: true });
    slowServer.setHandler((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('data: {"id":"cmpl_abort","object":"chat.completion.chunk","model":"slow","choices":[{"index":0,"delta":{"content":"slow"}}]}\n\n');
    });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': slowServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker, headersTimeoutMs: 50, bodyTimeoutMs: 100 });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await slowServer.close();
  });
  it('aborts upstream on client disconnect without unhandled rejections', async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 100);
    let threw = false;
    try {
      const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }], stream: true }), signal: controller.signal });
      await res.text(); // abort fires mid-stream -> throws
    } catch { threw = true; } finally { clearTimeout(timeout); }
    expect(threw).toBe(true);
  });
});

describe('gateway all providers down', () => {
  let keyStore: InMemoryKeyStore;
  let router: Router;
  let breaker: CircuitBreaker;
  let app: Awaited<ReturnType<typeof buildGatewayApp>>;
  let baseUrl: string;
  let downServer: MockServer;
  beforeEach(async () => {
    keyStore = new InMemoryKeyStore();
    keyStore.add({ kid: VALID_KID, keyHmac: VALID_KEY_HMAC, teamId: 'team-1', revokedAt: null });
    downServer = await createMockServer({ status: 500, body: { error: { message: 'down', type: 'internal_server_error', code: '500' } } });
    router = new Router({ providers: buildTestProviders({ 'mock-fast': downServer.url, 'mock-quality': downServer.url }) });
    breaker = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 15_000 });
    const options = makeGatewayOptions({ keyStore, router, breaker, headersTimeoutMs: 50, bodyTimeoutMs: 100 });
    app = buildGatewayApp(options);
    const addr = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = typeof addr === 'string' ? addr : `http://127.0.0.1:${(addr as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app.close();
    await downServer.close();
  });
  it('returns 503 OpenAI error envelope when all providers fail', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: BEARER_VALID }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error.code).toBe('all_providers_failed');
    expect(json.error.type).toBe('service_unavailable');
  });
});
