import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createEdgeProxyServer, parseEnvBool, resolveBackendTarget, validateOptionalHttpUrl } from '../src/proxy.js';

const servers: http.Server[] = [];

function startEchoServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<string> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => handler(req, res, Buffer.concat(chunks).toString('utf8')));
    });
    servers.push(srv);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function listenProxy(server: http.Server): Promise<string> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (!s) continue;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

describe('resolveBackendTarget', () => {
  it('routes gateway, control-plane, agent, and rejects unknown prefixes', () => {
    expect(resolveBackendTarget('/v1/chat/completions', true)).toEqual({
      target: 'gateway',
      path: '/v1/chat/completions',
    });
    expect(resolveBackendTarget('/healthz', false)).toEqual({ target: 'gateway', path: '/healthz' });
    expect(resolveBackendTarget('/metrics?fmt=1', false)).toEqual({ target: 'gateway', path: '/metrics?fmt=1' });
    expect(resolveBackendTarget('/api/stream', false)).toEqual({ target: 'control-plane', path: '/api/stream' });
    expect(resolveBackendTarget('/api/eval/providers', false)).toEqual({
      target: 'control-plane',
      path: '/api/eval/providers',
    });
    expect(resolveBackendTarget('/api/agent/orders?limit=5', true)).toEqual({
      target: 'refund-agent',
      path: '/orders?limit=5',
    });
    expect(resolveBackendTarget('/api/agent', true)).toEqual({
      target: 'refund-agent',
      path: '/',
    });
    expect(resolveBackendTarget('/api/agent/resolve', false)).toEqual({ target: 'refund-agent-missing' });
    expect(resolveBackendTarget('/unknown', false)).toBeNull();
  });

  it('rejects non-http(s) refund agent URLs', () => {
    expect(validateOptionalHttpUrl(undefined)).toBeUndefined();
    expect(validateOptionalHttpUrl('   ')).toBeUndefined();
    expect(validateOptionalHttpUrl('https://agent.example.com/')).toBe('https://agent.example.com');
    expect(() => validateOptionalHttpUrl('ftp://agent.example.com')).toThrow(/http/i);
    expect(() => validateOptionalHttpUrl('file:///etc/passwd')).toThrow(/http/i);
  });

  it('parses boolean env flags case-insensitively (e.g. Render True)', () => {
    expect(parseEnvBool('true')).toBe(true);
    expect(parseEnvBool('True')).toBe(true);
    expect(parseEnvBool(' TRUE ')).toBe(true);
    expect(parseEnvBool('false')).toBe(false);
    expect(parseEnvBool('')).toBe(false);
    expect(parseEnvBool(undefined)).toBe(false);
  });
});

describe('createEdgeProxyServer', () => {
  it('routes paths, strips spoofable headers, and adds security headers', async () => {
    const gwUrl = await startEchoServer((req, res, body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ service: 'gateway', url: req.url, headers: req.headers, body }));
    });
    const cpUrl = await startEchoServer((req, res, body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ service: 'control-plane', url: req.url, headers: req.headers, body }));
    });
    const agentUrl = await startEchoServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ service: 'refund-agent', url: req.url }));
    });

    const base = await listenProxy(
      createEdgeProxyServer({ gatewayUrl: gwUrl, controlPlaneUrl: cpUrl, refundAgentUrl: agentUrl }),
    );

    const gwRes = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Team-Id': 'spoofed',
        'X-Tomato-Internal': '1',
        'X-Kavrail-Internal': '1',
      },
      body: JSON.stringify({ model: 'auto' }),
    });
    expect(gwRes.status).toBe(200);
    expect(gwRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(gwRes.headers.get('x-frame-options')).toBe('DENY');
    expect(gwRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    const gwJson = (await gwRes.json()) as { service: string; url: string; headers: Record<string, unknown> };
    expect(gwJson.service).toBe('gateway');
    expect(gwJson.headers['x-team-id']).toBeUndefined();
    expect(gwJson.headers['x-tomato-internal']).toBeUndefined();
    expect(gwJson.headers['x-kavrail-internal']).toBeUndefined();

    const cpRes = await fetch(`${base}/api/eval/providers`);
    expect(cpRes.status).toBe(200);
    expect(((await cpRes.json()) as { service: string }).service).toBe('control-plane');

    const agentRes = await fetch(`${base}/api/agent/orders?limit=2`);
    expect(agentRes.status).toBe(200);
    expect(await agentRes.json()).toEqual({ service: 'refund-agent', url: '/orders?limit=2' });
  });

  it('returns 503 for /api/agent/* when refund agent is unset and 404 for unknown paths', async () => {
    const gwUrl = await startEchoServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    const base = await listenProxy(
      createEdgeProxyServer({ gatewayUrl: gwUrl, controlPlaneUrl: gwUrl }),
    );

    const agentRes = await fetch(`${base}/api/agent/orders`);
    expect(agentRes.status).toBe(503);
    const missRes = await fetch(`${base}/nope`);
    expect(missRes.status).toBe(404);
  });

  it('streams SSE chunks immediately without buffering', async () => {
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const gwUrl = await startEchoServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
      });
      res.write('data: {"chunk":1}\n\n');
      void secondGate.then(() => {
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    const base = await listenProxy(
      createEdgeProxyServer({ gatewayUrl: gwUrl, controlPlaneUrl: gwUrl }),
    );

    const res = await fetch(`${base}/v1/chat/completions`, { method: 'POST', body: '{}' });
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    const first = await Promise.race([
      reader!.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SSE buffered')), 1000)),
    ]);
    expect(new TextDecoder().decode(first.value)).toContain('"chunk":1');
    releaseSecond();
    const second = await reader!.read();
    expect(new TextDecoder().decode(second.value)).toContain('[DONE]');
  });

  it('rejects request bodies larger than 2 MB with HTTP 413', async () => {
    const gwUrl = await startEchoServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    const base = await listenProxy(
      createEdgeProxyServer({ gatewayUrl: gwUrl, controlPlaneUrl: gwUrl, maxBodyBytes: 1024 }),
    );

    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'x'.repeat(2048),
    });
    expect(res.status).toBe(413);
  });

  it('returns 502 when upstream is unreachable', async () => {
    const deadServer = http.createServer();
    await new Promise<void>((resolve) => deadServer.listen(0, '127.0.0.1', resolve));
    const addr = deadServer.address();
    if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
    const deadUrl = `http://127.0.0.1:${addr.port}`;
    await new Promise<void>((resolve) => deadServer.close(() => resolve()));

    const base = await listenProxy(
      createEdgeProxyServer({ gatewayUrl: deadUrl, controlPlaneUrl: deadUrl }),
    );
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(502);
  });
});
