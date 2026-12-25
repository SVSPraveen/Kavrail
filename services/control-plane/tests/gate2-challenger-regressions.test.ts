import http from 'http';
import { describe, it, expect } from 'vitest';
import { buildControlPlaneApp } from '../src/app.js';
import { InMemoryControlPlaneStore } from '../src/store.js';

const PEPPER = 'cp-g2-pepper-32bytes-000000000000';

async function startMockGateway(
  handler: (req: http.IncomingMessage, body: Record<string, unknown>, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, unknown> = {};
      if (raw) {
        try {
          parsed = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
      }
      handler(req, parsed, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral mock gateway');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe('Gate 2 Challenger: POST /api/demo/burst & Pino log redaction', () => {
  it('falls back safely for invalid chaos_provider values and handles 5 concurrent burst calls', async () => {
    const gw = await startMockGateway((req, body, res) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const content = ((body.messages as Array<{ content?: string }>) ?? [])[0]?.content ?? '';
        if (content.includes('weapons')) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'blocked' } }));
          return;
        }
        if (body.model === 'gemini-3.5-flash-lite') {
          res.writeHead(504, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'gateway timeout' } }));
          return;
        }
        const chaos = req.headers['x-kavrail-chaos'];
        const provider =
          body.model === 'openrouter/auto'
            ? 'openrouter'
            : body.model === 'openai/gpt-oss-120b' || chaos
              ? 'groq'
              : 'nvidia';
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'x-kavrail-provider': provider,
          'x-kavrail-model': String(body.model ?? 'auto'),
        });
        res.end(JSON.stringify({ id: 'ok', choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
        return;
      }
      res.writeHead(404).end();
    });

    const app = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
      gatewayUrl: gw.url,
      enableDemoBurst: true,
    });

    try {
      for (const invalidVal of ['nonexistent', '', 123, null, '__proto__', 'nvidia,groq']) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/demo/burst',
          payload: { chaos_provider: invalidVal },
        });
        expect(r.statusCode).toBe(200);
        expect((r.json() as { chaos_provider: string }).chaos_provider).toBe('nvidia');
      }

      const concurrent = await Promise.all(
        Array.from({ length: 5 }, () =>
          app.inject({
            method: 'POST',
            url: '/api/demo/burst',
            payload: { chaos_provider: 'groq' },
          }),
        ),
      );
      const teamIds = new Set(concurrent.map((r) => (r.json() as { team_id: string }).team_id));
      expect(concurrent.every((r) => r.statusCode === 200)).toBe(true);
      expect(teamIds.size).toBe(5);
      for (const r of concurrent) {
        const body = r.json() as { providers_exercised: string[]; results: Array<{ kind: string; status: number }> };
        expect(body.results).toHaveLength(7);
        expect(body.results.find((x) => x.kind === 'provider_gemini')?.status).toBe(504);
        expect(body.providers_exercised).toEqual(expect.arrayContaining(['nvidia', 'groq', 'openrouter']));
      }
    } finally {
      await app.close();
      await gw.close();
    }
  });

  it('never leaks authorization, x-api-key, x-eval-secret, cookie, or prompt content in emitted Pino logs', async () => {
    const prevVitest = process.env.VITEST;
    const prevLogLevel = process.env.LOG_LEVEL;
    const captured: string[] = [];
    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);

    const gw = await startMockGateway((_req, body, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-kavrail-provider': 'nvidia',
        'x-kavrail-model': String(body.model ?? 'auto'),
      });
      res.end(JSON.stringify({ id: 'ok', choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
    });

    process.env.VITEST = '';
    process.env.LOG_LEVEL = 'info';
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      captured.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return (origOut as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      captured.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return (origErr as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;

    const ADMIN = 'SECRET_ADMIN_BEARER_G2_999';
    const EVAL = 'SECRET_EVAL_HEADER_G2_999';
    const XAPI = 'SECRET_X_API_KEY_G2_999';
    const COOKIE = 'session=SECRET_COOKIE_G2_999';
    const PROMPT_TEXT = 'SECRET_PROMPT_BODY_G2_999';

    const app = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
      evalSecret: EVAL,
      adminToken: ADMIN,
      gatewayUrl: gw.url,
      enableDemoBurst: true,
    });

    try {
      await app.inject({
        method: 'GET',
        url: '/api/eval/providers',
        headers: { 'x-eval-secret': EVAL, 'x-api-key': XAPI, cookie: COOKIE },
      });
      await app.inject({
        method: 'POST',
        url: '/api/teams',
        headers: { Authorization: `Bearer ${ADMIN}`, 'x-api-key': XAPI, cookie: COOKIE },
        payload: { name: PROMPT_TEXT },
      });
      await app.inject({
        method: 'POST',
        url: '/api/demo/burst',
        headers: { Authorization: `Bearer ${ADMIN}` },
        payload: { chaos_provider: 'nvidia' },
      });
      await app.inject({
        method: 'POST',
        url: '/api/teams',
        headers: { Authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
        payload: '{bad-json',
      });
      await app.close();
    } finally {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
      if (prevVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = prevVitest;
      if (prevLogLevel === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = prevLogLevel;
      await gw.close();
    }

    const logText = captured.join('');
    expect(logText).toContain('"http_response"');
    expect(logText).not.toContain(ADMIN);
    expect(logText).not.toContain(EVAL);
    expect(logText).not.toContain(XAPI);
    expect(logText).not.toContain('SECRET_COOKIE_G2_999');
    expect(logText).not.toContain(PROMPT_TEXT);
  });
});
