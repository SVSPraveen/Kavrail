import http from 'http';
import type { AddressInfo } from 'net';
import { mkdtempSync, readFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditLogger } from '../src/audit.js';
import { buildUpstreamEndpoint, startProxyServer, validateUpstreamUrl, type RunningProxy } from '../src/proxy.js';

interface CapturedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop()!;
    await close();
  }
});

async function startMockUpstream(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void): Promise<{ url: string; captured: CapturedRequest[] }> {
  const captured: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      captured.push({ url: req.url ?? '', headers: req.headers, body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${port}`, captured };
}

async function trackProxy(proxy: RunningProxy): Promise<RunningProxy> {
  closers.push(() => proxy.close());
  return proxy;
}

describe('Kavrail loopback HTTP proxy', () => {
  it('blocks cloud metadata SSRF targets and prevents double /v1/v1 joins', () => {
    expect(() => validateUpstreamUrl('http://169.254.169.254/latest/meta-data')).toThrow(/SSRF/);
    expect(() => validateUpstreamUrl('http://[::ffff:169.254.169.254]/latest/meta-data')).toThrow(/SSRF/);
    expect(() => validateUpstreamUrl('http://metadata.google.internal')).toThrow(/SSRF/);
    expect(() => validateUpstreamUrl('ftp://example.com')).toThrow(/http/);
    expect(() => validateUpstreamUrl('https://user:pass@api.openai.com/v1')).toThrow(/credentials/);

    expect(buildUpstreamEndpoint(validateUpstreamUrl('https://api.openai.com/v1'), '/v1/chat/completions'))
      .toBe('https://api.openai.com/v1/chat/completions');
    expect(buildUpstreamEndpoint(validateUpstreamUrl('http://127.0.0.1:9000'), '/v1/messages'))
      .toBe('http://127.0.0.1:9000/v1/messages');
  });

  it('defaults to warn mode: forwards untouched payload while logging secret warning to JSONL without raw secret', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'kavrail-proxy-'));
    const logPath = path.join(dir, 'audit.jsonl');
    const fakeKey = `nvapi-${'WARNMODE0123456789ABCDEF'}`;
    const fakeAuth = `sk-proj-${'AUTHHEADER0123456789'}`;
    const upstream = await startMockUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-1',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 3 },
      }));
    });
    const proxy = await trackProxy(await startProxyServer({
      upstreamUrl: upstream.url,
      port: 0,
      auditLogger: new AuditLogger(logPath),
      onLog: () => {},
    }));

    const res = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fakeAuth}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: `key=${fakeKey}` }] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-kavrail-mode')).toBe('warn');
    expect(res.headers.get('x-kavrail-action')).toBe('warn');
    expect(res.headers.get('x-kavrail-secrets-found')).toBe('1');
    expect(upstream.captured[0]?.body).toContain(fakeKey);
    expect(upstream.captured[0]?.headers.authorization).toBe(`Bearer ${fakeAuth}`);

    const auditRaw = readFileSync(logPath, 'utf8');
    expect(auditRaw).not.toContain(fakeKey);
    expect(auditRaw).not.toContain(fakeAuth);
    expect(auditRaw).toContain('"action":"warn"');
  });

  it('enforce mode scrubs secrets outbound & in 3-byte split OpenAI SSE streams', async () => {
    const fakeIn = `gsk_${'INBOUNDSECRET012345678'}`;
    const fakeOut = `ghp_${'STREAMEGRESS0123456789AB'}`;
    const p1 = fakeOut.slice(0, 9);
    const p2 = fakeOut.slice(9);
    const upstream = await startMockUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      const ssePayload =
        `data: ${JSON.stringify({ id: 'c1', model: 'm1', choices: [{ index: 0, delta: { content: `here is ${p1}` }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'c1', model: 'm1', choices: [{ index: 0, delta: { content: `${p2} done`, reasoning_content: `r=${p1}` }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'c1', model: 'm1', choices: [{ index: 0, delta: { reasoning_content: p2 }, finish_reason: 'stop' }] })}\n\n` +
        `data: ${JSON.stringify({ id: 'c1', model: 'm1', choices: [], usage: { prompt_tokens: 10, completion_tokens: 8 } })}\n\n` +
        'data: [DONE]\n\n';
      const buf = Buffer.from(ssePayload, 'utf8');
      let offset = 0;
      const sendNext = (): void => {
        if (offset >= buf.length) {
          res.end();
          return;
        }
        res.write(buf.subarray(offset, offset + 3));
        offset += 3;
        setImmediate(sendNext);
      };
      sendNext();
    });

    const proxy = await trackProxy(await startProxyServer({
      upstreamUrl: upstream.url,
      port: 0,
      mode: 'enforce',
      onLog: () => {},
    }));

    const res = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: `use ${fakeIn}` }] }),
    });
    expect(res.status).toBe(200);
    expect(upstream.captured[0]?.body).not.toContain(fakeIn);
    expect(upstream.captured[0]?.body).toContain('<KV_SEC_');

    const streamText = await res.text();
    expect(streamText).not.toContain(fakeOut);
    expect(streamText).not.toContain(p2);
    expect(streamText).toContain('<KV_SEC_');
    expect(streamText).toContain('data: [DONE]');
    expect(proxy.getStats().secretsSwapped).toBeGreaterThanOrEqual(3);
  });

  it('supports Anthropic /v1/messages non-stream and streaming SSE redaction', async () => {
    const fakeKey = `nvapi-${'ANTHROPIC0123456789ABC'}`;
    const p1 = fakeKey.slice(0, 10);
    const p2 = fakeKey.slice(10);
    const upstream = await startMockUpstream((req, res, body) => {
      const parsed = JSON.parse(body) as { stream?: boolean };
      expect(req.url).toBe('/v1/messages');
      if (!parsed.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'msg_1',
          type: 'message',
          content: [{ type: 'text', text: `leaked ${fakeKey}` }],
          usage: { input_tokens: 20, output_tokens: 10 },
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 15 } } })}\n\n` +
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p1 } })}\n\n` +
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p2 } })}\n\n` +
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n` +
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 9 } })}\n\n` +
        `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
      );
    });

    const proxy = await trackProxy(await startProxyServer({
      upstreamUrl: upstream.url,
      port: 0,
      mode: 'enforce',
      onLog: () => {},
    }));

    const r1 = await fetch(`${proxy.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'ant-test', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-3-5-sonnet', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(r1.status).toBe(200);
    const t1 = await r1.text();
    expect(t1).not.toContain(fakeKey);
    expect(t1).toContain('<KV_SEC_');

    const r2 = await fetch(`${proxy.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-3-5-sonnet', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(r2.status).toBe(200);
    const t2 = await r2.text();
    expect(t2).not.toContain(fakeKey);
    expect(t2).not.toContain(p2);
    expect(t2).toContain('<KV_SEC_');
    expect(t2).toContain('message_stop');
  });

  it('enforces budget cap (including 0n strictly) with HTTP 429 and body limit with 413', async () => {
    const upstream = await startMockUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    const proxy = await trackProxy(await startProxyServer({
      upstreamUrl: upstream.url,
      port: 0,
      mode: 'enforce',
      capMicro: 0n,
      maxBodyBytes: 128,
      onLog: () => {},
    }));

    const r429 = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(r429.status).toBe(429);
    expect(upstream.captured.length).toBe(0);

    const r413 = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'x'.repeat(256) }] }),
    });
    expect(r413.status).toBe(413);
  });
});
