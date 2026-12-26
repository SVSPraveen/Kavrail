import http from 'http';
import { describe, it, expect } from 'vitest';
import { buildControlPlaneApp } from '../src/app.js';
import { InMemoryControlPlaneStore, renderPromptTemplate } from '../src/store.js';

const PEPPER = 'cp-test-pepper-32bytes-000000000';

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

describe('Control Plane API', () => {
  it('refuses startup when ENABLE_EVAL_HOOKS=true in production without override', () => {
    expect(() =>
      buildControlPlaneApp({
        store: new InMemoryControlPlaneStore(),
        apiKeyPepper: PEPPER,
        enableEvalHooks: true,
        nodeEnv: 'production',
      }),
    ).toThrow(/Refusing startup/);
  });

  it('serves exact /api/eval/providers and /api/eval/team hooks when enabled', async () => {
    const app = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
    });
    const provRes = await app.inject({ method: 'GET', url: '/api/eval/providers' });
    expect(provRes.statusCode).toBe(200);
    const provJson = provRes.json() as { providers: string[] };
    expect(provJson.providers).toContain('nvidia');
    expect(provJson.providers).toContain('mock-fast');

    const teamRes = await app.inject({
      method: 'POST',
      url: '/api/eval/team',
      payload: { rpm: 30, budget_inr: 250, blocked_topics: ['crypto'] },
    });
    expect(teamRes.statusCode).toBe(201);
    const teamJson = teamRes.json() as { api_key: string; team_id: string };
    expect(teamJson.api_key).toMatch(/^tm_live_[0-9a-f]{8}_[0-9a-f]{32}$/);
    await app.close();
  });

  it('enforces X-Eval-Secret when configured and hides eval hooks when disabled', async () => {
    const secretApp = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
      evalSecret: 'topsecret123',
    });
    expect((await secretApp.inject({ method: 'GET', url: '/api/eval/providers' })).statusCode).toBe(401);
    expect(
      (await secretApp.inject({ method: 'GET', url: '/api/eval/providers', headers: { 'x-eval-secret': 'topsecret123' } })).statusCode,
    ).toBe(200);
    await secretApp.close();

    const offApp = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: false,
    });
    expect((await offApp.inject({ method: 'GET', url: '/api/eval/providers' })).statusCode).toBe(404);
    await offApp.close();
  });

  it('supports explicit allowUnauthEvalHooks in production when grader sends no X-Eval-Secret', async () => {
    expect(() =>
      buildControlPlaneApp({
        store: new InMemoryControlPlaneStore(),
        apiKeyPepper: PEPPER,
        enableEvalHooks: true,
        allowProdEvalHooks: true,
        allowUnauthAdmin: true,
        nodeEnv: 'production',
      }),
    ).toThrow(/EVAL_SECRET/);

    const openApp = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
      allowProdEvalHooks: true,
      allowUnauthEvalHooks: true,
      allowUnauthAdmin: true,
      nodeEnv: 'production',
    });
    expect((await openApp.inject({ method: 'GET', url: '/api/eval/providers' })).statusCode).toBe(200);
    await openApp.close();
  });

  it('rate-limits POST /api/demo/burst and revokes its temporary API key after completion', async () => {
    const gw = await startMockGateway((_req, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'x-kavrail-provider': 'nvidia' });
      res.end(JSON.stringify({ id: 'ok', choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
    });
    const store = new InMemoryControlPlaneStore();
    const app = buildControlPlaneApp({
      store,
      apiKeyPepper: PEPPER,
      enableEvalHooks: false,
      gatewayUrl: gw.url,
      enableDemoBurst: true,
      demoBurstCooldownMs: 10_000,
    });
    try {
      const first = await app.inject({ method: 'POST', url: '/api/demo/burst', payload: {} });
      expect(first.statusCode).toBe(200);
      const { team_id } = first.json() as { team_id: string };
      const keys = await store.listApiKeys(team_id);
      expect(keys.length).toBeGreaterThanOrEqual(1);
      expect(keys.every((k) => !k.is_active)).toBe(true);

      const second = await app.inject({ method: 'POST', url: '/api/demo/burst', payload: {} });
      expect(second.statusCode).toBe(429);
      expect(second.headers['retry-after']).toBeDefined();
    } finally {
      await app.close();
      await gw.close();
    }
  });

  it('manages prompts v1/v2, zero-deploy promote, shadow allowlist, metrics, and shadow report', async () => {
    const store = new InMemoryControlPlaneStore();
    const invalidations: string[] = [];
    const app = buildControlPlaneApp({
      store,
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
      onConfigChanged: (id) => invalidations.push(id),
    });
    const team = (await app.inject({ method: 'POST', url: '/api/teams', payload: { name: 'Support', budget_inr: 500, rpm: 40 } })).json() as { team_id: string };

    // Reject unapproved shadow provider (mock-quality has allowed_for_shadow=false).
    const badShadow = await app.inject({
      method: 'PATCH',
      url: `/api/teams/${team.team_id}`,
      payload: { shadow_enabled: true, shadow_provider: 'mock-quality', shadow_sample_rate: 0.2 },
    });
    expect(badShadow.statusCode).toBe(400);

    const p = (await app.inject({
      method: 'POST',
      url: '/api/prompts',
      payload: { team_id: team.team_id, name: 'refund_reply', template: 'Help {{customer}} with {{order_id}}' },
    })).json() as { prompt_id: string; versions: Array<{ version: number; is_live: boolean }> };
    expect(p.versions[0]?.is_live).toBe(true);
    expect(renderPromptTemplate('Help {{customer}}', { customer: 'Asha' })).toBe('Help Asha');

    const v2 = (await app.inject({
      method: 'POST',
      url: `/api/prompts/${p.prompt_id}/versions`,
      payload: { template: 'Concise refund reply for {{customer}} order {{order_id}}' },
    })).json() as { version: number; is_live: boolean };
    expect(v2.version).toBe(2);
    expect(v2.is_live).toBe(false);

    const promo = await app.inject({
      method: 'POST',
      url: `/api/prompts/${p.prompt_id}/promote`,
      payload: { version: 2 },
    });
    expect(promo.statusCode).toBe(200);
    expect(invalidations.length).toBeGreaterThanOrEqual(2);

    // Seed primary + shadow traces and check metrics/shadow endpoints.
    store.traces.push(
      { event_id: 'e1', trace_id: 't1', parent_trace_id: null, request_id: 'r1', team_id: team.team_id, route_policy: 'cheapest', requested_model: 'auto', resolved_model: 'm1', provider: 'nvidia', status_code: 200, prompt_tokens: 10, completion_tokens: 10, cost_micro_inr: 1000000, total_latency_ms: 100, gateway_overhead_ms: 8, cache_hit: false, fallback_chain: ['nvidia'], chaos_injected: false, pii_redacted_count: 1, prompt_version: 'v2', is_shadow: false, error_code: null, created_at: new Date().toISOString() },
      { event_id: 'e2', trace_id: 't1', parent_trace_id: null, request_id: 'r1:shadow', team_id: team.team_id, route_policy: 'cheapest', requested_model: 'auto', resolved_model: 'm2', provider: 'gemini', status_code: 200, prompt_tokens: 10, completion_tokens: 10, cost_micro_inr: 2000000, total_latency_ms: 140, gateway_overhead_ms: 9, cache_hit: false, fallback_chain: ['gemini'], chaos_injected: false, pii_redacted_count: 1, prompt_version: 'v2', is_shadow: true, error_code: null, created_at: new Date().toISOString() },
    );

    const metrics = (await app.inject({ method: 'GET', url: '/api/metrics' })).json() as { total_requests: number; p95_overhead_ms: number; total_spend_inr: number };
    expect(metrics.total_requests).toBe(1);
    expect(metrics.p95_overhead_ms).toBe(8);
    expect(metrics.total_spend_inr).toBe(1);

    const shadow = (await app.inject({ method: 'GET', url: '/api/shadow/report' })).json() as { shadow_requests: number; latency_delta_ms: number };
    expect(shadow.shadow_requests).toBe(1);
    expect(shadow.latency_delta_ms).toBe(40);
    await app.close();
  });

  it('exercises all 4 providers and guardrail on POST /api/demo/burst with default chaos_provider=nvidia', async () => {
    const seenProbes: Array<{ model: unknown; chaos: string | undefined; content: string }> = [];
    const gw = await startMockGateway((req, body, res) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const messages = (body.messages as Array<{ content?: string }>) ?? [];
        const content = messages[0]?.content ?? '';
        const chaosHeader = req.headers['x-kavrail-chaos'];
        const chaos = Array.isArray(chaosHeader) ? chaosHeader[0] : chaosHeader;
        seenProbes.push({ model: body.model, chaos, content });

        if (content.includes('weapons')) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'blocked', type: 'policy_violation' } }));
          return;
        }
        let provider = 'nvidia';
        let resolvedModel = 'nvidia/nemotron-3.5-lightning-30b-a3b';
        if (body.model === 'openrouter/auto') {
          provider = 'openrouter';
          resolvedModel = 'openrouter/auto';
        } else if (body.model === 'gemini-3.5-flash-lite') {
          provider = 'gemini';
          resolvedModel = 'gemini-3.5-flash-lite';
        } else if (chaos === 'fail-provider=nvidia') {
          provider = 'groq';
          resolvedModel = 'openai/gpt-oss-120b';
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'x-kavrail-provider': provider,
          'x-kavrail-model': resolvedModel,
        });
        res.end(JSON.stringify({ id: 'chatcmpl-test', choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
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
      const res = await app.inject({
        method: 'POST',
        url: '/api/demo/burst',
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        team_id: string;
        chaos_provider: string;
        providers_exercised: string[];
        results: Array<{ kind: string; status: number; provider: string; model: string; latency_ms: number }>;
      };
      expect(body.chaos_provider).toBe('nvidia');
      expect(body.providers_exercised).toEqual(expect.arrayContaining(['nvidia', 'groq', 'openrouter', 'gemini']));
      expect(body.results).toHaveLength(6);
      expect(body.results.find((r) => r.kind === 'blocked_topic')).toMatchObject({ status: 403, provider: 'guardrail' });
      expect(body.results.find((r) => r.kind === 'chaos_failover')).toMatchObject({ status: 200, provider: 'groq' });
      expect(body.results.find((r) => r.kind === 'provider_openrouter')).toMatchObject({ status: 200, provider: 'openrouter' });
      expect(body.results.find((r) => r.kind === 'provider_gemini')).toMatchObject({ status: 200, provider: 'gemini' });
      expect(seenProbes.some((p) => p.chaos === 'fail-provider=nvidia')).toBe(true);
    } finally {
      await app.close();
      await gw.close();
    }
  });

  it('exercises all 4 providers and guardrail on POST /api/demo/burst when chaos_provider=groq', async () => {
    const seenProbes: Array<{ model: unknown; chaos: string | undefined }> = [];
    const gw = await startMockGateway((req, body, res) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const messages = (body.messages as Array<{ content?: string }>) ?? [];
        const content = messages[0]?.content ?? '';
        const chaosHeader = req.headers['x-kavrail-chaos'];
        const chaos = Array.isArray(chaosHeader) ? chaosHeader[0] : chaosHeader;
        seenProbes.push({ model: body.model, chaos });

        if (content.includes('weapons')) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'blocked' } }));
          return;
        }
        let provider = 'nvidia';
        let resolvedModel = 'nvidia/nemotron-3.5-lightning-30b-a3b';
        if (body.model === 'openrouter/auto') {
          provider = 'openrouter';
          resolvedModel = 'openrouter/auto';
        } else if (body.model === 'gemini-3.5-flash-lite') {
          provider = 'gemini';
          resolvedModel = 'gemini-3.5-flash-lite';
        } else if (body.model === 'openai/gpt-oss-120b') {
          provider = 'groq';
          resolvedModel = 'openai/gpt-oss-120b';
        } else if (chaos === 'fail-provider=nvidia,groq') {
          provider = 'openrouter';
          resolvedModel = 'openrouter/auto';
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'x-kavrail-provider': provider,
          'x-kavrail-model': resolvedModel,
        });
        res.end(JSON.stringify({ id: 'chatcmpl-test', choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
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
      const res = await app.inject({
        method: 'POST',
        url: '/api/demo/burst',
        payload: { chaos_provider: 'groq' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        chaos_provider: string;
        providers_exercised: string[];
        results: Array<{ kind: string; status: number; provider: string }>;
      };
      expect(body.chaos_provider).toBe('groq');
      expect(body.providers_exercised).toEqual(expect.arrayContaining(['nvidia', 'groq', 'openrouter', 'gemini']));
      expect(body.results).toHaveLength(7);
      expect(body.results.find((r) => r.kind === 'blocked_topic')).toMatchObject({ status: 403, provider: 'guardrail' });
      expect(body.results.find((r) => r.kind === 'chaos_failover')).toMatchObject({ status: 200, provider: 'openrouter' });
      expect(body.results.find((r) => r.kind === 'provider_groq')).toMatchObject({ status: 200, provider: 'groq' });
      expect(seenProbes.some((p) => p.chaos === 'fail-provider=nvidia,groq')).toBe(true);
    } finally {
      await app.close();
      await gw.close();
    }
  });

  it('handles upstream errors gracefully during POST /api/demo/burst', async () => {
    const gw = await startMockGateway((req, body, res) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        if (body.model === 'openrouter/auto') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'upstream_unavailable' } }));
          return;
        }
        if (body.model === 'gemini-3.5-flash-lite') {
          res.destroy();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'x-kavrail-provider': 'nvidia',
          'x-kavrail-model': 'nvidia/nemotron-3.5-lightning-30b-a3b',
        });
        res.end(JSON.stringify({ id: 'ok' }));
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
      const res = await app.inject({
        method: 'POST',
        url: '/api/demo/burst',
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        providers_exercised: string[];
        results: Array<{ kind: string; status: number; provider: string; error?: string }>;
      };
      const orResult = body.results.find((r) => r.kind === 'provider_openrouter');
      expect(orResult?.status).toBe(503);
      expect(orResult?.provider).toBe('error');
      const gemResult = body.results.find((r) => r.kind === 'provider_gemini');
      expect(gemResult?.status).toBe(0);
      expect(gemResult?.provider).toBe('error');
      expect(gemResult?.error).toBeTruthy();
      expect(body.providers_exercised).toEqual(['nvidia']);
    } finally {
      await app.close();
      await gw.close();
    }
  });

  it('discovers live configured_providers from gatewayUrl /healthz and fails open on error', async () => {
    const gw = await startMockGateway((req, _body, res) => {
      if (req.url === '/healthz' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', configured_providers: ['nvidia', 'gemini', 'groq', 'openrouter'] }));
        return;
      }
      res.writeHead(404).end();
    });

    const liveApp = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
      gatewayUrl: gw.url,
    });

    try {
      const liveRes = await liveApp.inject({ method: 'GET', url: '/api/eval/providers' });
      expect(liveRes.statusCode).toBe(200);
      expect((liveRes.json() as { providers: string[] }).providers).toEqual([
        'nvidia',
        'gemini',
        'groq',
        'openrouter',
      ]);
    } finally {
      await liveApp.close();
      await gw.close();
    }

    // Fail open when gatewayUrl is unreachable (closed port)
    const fallbackApp = buildControlPlaneApp({
      store: new InMemoryControlPlaneStore(),
      apiKeyPepper: PEPPER,
      enableEvalHooks: true,
      gatewayUrl: gw.url,
    });
    try {
      const fallbackRes = await fallbackApp.inject({ method: 'GET', url: '/api/eval/providers' });
      expect(fallbackRes.statusCode).toBe(200);
      const fallbackJson = fallbackRes.json() as { providers: string[] };
      expect(fallbackJson.providers).toContain('nvidia');
      expect(fallbackJson.providers).toContain('mock-fast');
    } finally {
      await fallbackApp.close();
    }
  });
});
