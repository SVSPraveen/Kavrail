import crypto from 'crypto';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { readFileSync } from 'fs';
import { z } from 'zod';
import { EvalTeamRequestSchema, ProvidersConfigSchema, type ProvidersConfig } from '@tomato/contracts';
import {
  computeMetrics,
  computeShadowReport,
  type ControlPlaneStore,
} from './store.js';

export interface ControlPlaneOptions {
  store: ControlPlaneStore;
  apiKeyPepper: string;
  enableEvalHooks: boolean;
  allowProdEvalHooks?: boolean;
  allowUnauthEvalHooks?: boolean;
  nodeEnv?: string;
  evalSecret?: string;
  adminToken?: string;
  allowUnauthAdmin?: boolean;
  providers?: ProvidersConfig;
  onConfigChanged?: (teamId: string) => void;
  onEvalJobQueued?: (job: { eval_run_id: string; team_id: string; dataset_id: string; prompt_id: string; v_from: number; v_to: number; models: string[] }) => void;
  subscribeLiveEvents?: (onEvent: (jsonPayload: string) => void) => Promise<() => Promise<void>>;
  gatewayUrl?: string;
  enableDemoBurst?: boolean;
  demoBurstCooldownMs?: number;
}

function loadDefaultProviders(): ProvidersConfig {
  const raw = JSON.parse(
    readFileSync(new URL('../../../config/providers.json', import.meta.url), 'utf8'),
  );
  return ProvidersConfigSchema.parse(raw);
}

function timingSafeEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function buildControlPlaneApp(options: ControlPlaneOptions): FastifyInstance {
  const env = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const MAX_SSE_CLIENTS = 64;
  let activeSseClients = 0;
  // Security P0 guards: refuse accidental open eval hooks or unauthenticated admin API in production.
  if (env === 'production' && options.enableEvalHooks && !options.allowProdEvalHooks) {
    throw new Error('Refusing startup: ENABLE_EVAL_HOOKS=true in production requires ALLOW_PROD_EVAL_HOOKS=true');
  }
  if (env === 'production' && options.enableEvalHooks && !options.allowUnauthEvalHooks && (!options.evalSecret || options.evalSecret.length < 16)) {
    throw new Error('Refusing startup: ENABLE_EVAL_HOOKS=true in production requires EVAL_SECRET (>=16 chars) or ALLOW_UNAUTH_EVAL_HOOKS=true');
  }
  if (env === 'production' && !options.adminToken && !options.allowUnauthAdmin) {
    throw new Error('Refusing startup: ADMIN_API_TOKEN is required in production (or ALLOW_UNAUTH_ADMIN=true)');
  }

  const providers = options.providers ?? loadDefaultProviders();
  const app = Fastify({
    logger: {
      level: process.env.VITEST ? 'silent' : (process.env.LOG_LEVEL ?? 'info'),
      redact: ['req.headers.authorization', 'req.headers["x-eval-secret"]', 'req.headers.cookie'],
    },
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1024 * 1024,
  });

  const reqStartTimes = new WeakMap<object, number>();
  app.addHook('onRequest', async (req) => {
    reqStartTimes.set(req, performance.now());
  });
  app.addHook('onResponse', async (req, reply) => {
    const t0 = reqStartTimes.get(req);
    const latencyMs =
      t0 !== undefined ? Number((performance.now() - t0).toFixed(1)) : Number(reply.elapsedTime.toFixed(1));
    const urlPath = req.url.split('?')[0] ?? req.url;
    app.log.info(
      {
        reqId: req.id,
        method: req.method,
        url: urlPath,
        statusCode: reply.statusCode,
        latencyMs,
      },
      'http_response',
    );
  });

  const rawCors = process.env.CORS_ORIGIN?.trim();
  void app.register(cors, {
    origin: rawCors ? rawCors.split(',').map((s) => s.trim()).filter(Boolean) : false,
  });

  if (options.adminToken) {
    const expectedAdmin = options.adminToken;
    app.addHook('onRequest', async (req, reply) => {
      const path = req.url.split('?')[0] ?? req.url;
      if (path === '/api/healthz' || path.startsWith('/api/eval/')) return;
      const auth = req.headers.authorization;
      const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!token || !timingSafeEquals(token, expectedAdmin)) {
        return reply.status(401).send({ error: 'unauthorized' });
      }
    });
  }

  app.get('/api/healthz', async () => ({
    status: 'ok',
    service: 'kavrail-control-plane',
    eval_hooks_enabled: options.enableEvalHooks,
  }));

  // Env-gated automated evaluation hooks (exact required contract).
  if (options.enableEvalHooks) {
    const checkEvalSecret = (headerVal: string | string[] | undefined): boolean => {
      if (!options.evalSecret) return env !== 'production' || Boolean(options.allowUnauthEvalHooks);
      const provided = Array.isArray(headerVal) ? headerVal[0] : headerVal;
      if (!provided) return false;
      return timingSafeEquals(provided, options.evalSecret);
    };

    app.get('/api/eval/providers', async (req, reply) => {
      if (!checkEvalSecret(req.headers['x-eval-secret'])) {
        return reply.status(401).send({ error: 'unauthorized' });
      }
      const gwUrl = options.gatewayUrl?.trim();
      if (gwUrl) {
        try {
          const res = await fetch(`${gwUrl.replace(/\/$/, '')}/healthz`, {
            signal: AbortSignal.timeout(400),
          });
          if (res.ok) {
            const health = (await res.json()) as { configured_providers?: unknown };
            if (
              Array.isArray(health.configured_providers) &&
              health.configured_providers.length > 0 &&
              health.configured_providers.every((p): p is string => typeof p === 'string' && p.length > 0)
            ) {
              return { providers: health.configured_providers };
            }
          }
        } catch {
          // Fail open to local env/config discovery below.
        }
      }
      const configured = providers
        .filter((p) =>
          p.enabled_by_default
            ? Boolean(process.env[p.env_key])
            : Boolean(process.env.MOCK_PROVIDER_URL),
        )
        .map((p) => p.id);
      return { providers: configured.length > 0 ? configured : providers.map((p) => p.id) };
    });

    app.post('/api/eval/team', async (req, reply) => {
      if (!checkEvalSecret(req.headers['x-eval-secret'])) {
        return reply.status(401).send({ error: 'unauthorized' });
      }
      const parsed = EvalTeamRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const team = await options.store.createTeam({
        name: `eval-${Date.now()}`,
        rpm: parsed.data.rpm ?? 120,
        budget_inr: parsed.data.budget_inr ?? 1000,
        token_budget: parsed.data.token_budget,
        blocked_topics: parsed.data.blocked_topics ?? [],
        route_policy: 'cheapest',
      });
      const { api_key } = await options.store.createApiKey({
        team_id: team.team_id,
        pepper: options.apiKeyPepper,
        label: 'eval-auto-key',
      });
      options.onConfigChanged?.(team.team_id);
      return reply.status(201).send({ api_key, team_id: team.team_id });
    });
  }

  // Teams & Keys
  const CreateTeamBody = z.object({
    name: z.string().min(1).max(120),
    budget_inr: z.number().nonnegative().max(1_000_000_000).optional(),
    token_budget: z.number().int().nonnegative().nullable().optional(),
    rpm: z.number().int().positive().optional(),
    blocked_topics: z.array(z.string().max(120)).max(50).optional(),
    route_policy: z.enum(['cheapest', 'fastest', 'best_quality']).optional(),
  });
  const UpdateTeamBody = z.object({
    name: z.string().min(1).max(120).optional(),
    budget_inr: z.number().nonnegative().max(1_000_000_000).optional(),
    token_budget: z.number().int().nonnegative().nullable().optional(),
    rpm: z.number().int().positive().optional(),
    blocked_topics: z.array(z.string().max(120)).max(50).optional(),
    route_policy: z.enum(['cheapest', 'fastest', 'best_quality']).optional(),
    shadow_enabled: z.boolean().optional(),
    shadow_provider: z.string().nullable().optional(),
    shadow_sample_rate: z.number().min(0).max(1).optional(),
    pii_mode: z.enum(['redact', 'off']).optional(),
  });

  app.get('/api/teams', async () => ({ teams: await options.store.listTeams() }));
  app.post('/api/teams', async (req, reply) => {
    const parsed = CreateTeamBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const team = await options.store.createTeam(parsed.data);
    options.onConfigChanged?.(team.team_id);
    return reply.status(201).send(team);
  });
  app.patch('/api/teams/:teamId', async (req, reply) => {
    const { teamId } = req.params as { teamId: string };
    const parsed = UpdateTeamBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    if (parsed.data.shadow_provider) {
      const target = providers.find((p) => p.id === parsed.data.shadow_provider);
      if (!target || !target.allowed_for_shadow) {
        return reply.status(400).send({ error: 'shadow_provider is not allowlisted for shadow traffic' });
      }
    }
    const updated = await options.store.updateTeam(teamId, parsed.data);
    if (!updated) return reply.status(404).send({ error: 'team not found' });
    options.onConfigChanged?.(teamId);
    return updated;
  });

  app.get('/api/teams/:teamId/keys', async (req) => {
    const { teamId } = req.params as { teamId: string };
    return { keys: await options.store.listApiKeys(teamId) };
  });
  app.post('/api/teams/:teamId/keys', async (req, reply) => {
    const { teamId } = req.params as { teamId: string };
    const parsed = z.object({ label: z.string().max(120).optional(), rpm_limit: z.number().int().positive().nullable().optional() }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const created = await options.store.createApiKey({
      team_id: teamId,
      pepper: options.apiKeyPepper,
      label: parsed.data.label,
      rpm_limit: parsed.data.rpm_limit,
    });
    options.onConfigChanged?.(teamId);
    return reply.status(201).send({
      api_key: created.api_key,
      kid: created.record.kid,
      team_id: created.record.team_id,
      label: created.record.label,
    });
  });
  app.delete('/api/keys/:kid', async (req, reply) => {
    const { kid } = req.params as { kid: string };
    const ok = await options.store.revokeApiKey(kid);
    if (!ok) return reply.status(404).send({ error: 'key not found' });
    options.onConfigChanged?.('*');
    return { ok: true, kid };
  });

  // Prompt Registry (zero-deploy promote!)
  app.get('/api/prompts', async (req) => {
    const q = req.query as { team_id?: string };
    return { prompts: await options.store.listPrompts(q.team_id) };
  });
  app.post('/api/prompts', async (req, reply) => {
    const parsed = z.object({
      team_id: z.string().min(1),
      name: z.string().min(1).max(120),
      description: z.string().optional(),
      template: z.string().min(1),
      variables: z.array(z.string()).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const prompt = await options.store.createPrompt(parsed.data);
    options.onConfigChanged?.(prompt.team_id);
    return reply.status(201).send(prompt);
  });
  app.post('/api/prompts/:promptId/versions', async (req, reply) => {
    const { promptId } = req.params as { promptId: string };
    const parsed = z.object({ template: z.string().min(1), variables: z.array(z.string()).optional() }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const v = await options.store.addPromptVersion(promptId, parsed.data);
    if (!v) return reply.status(404).send({ error: 'prompt not found' });
    return reply.status(201).send(v);
  });
  app.post('/api/prompts/:promptId/promote', async (req, reply) => {
    const { promptId } = req.params as { promptId: string };
    const parsed = z.object({ version: z.number().int().positive() }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const promoted = await options.store.promotePromptVersion(promptId, parsed.data.version);
    if (!promoted) return reply.status(404).send({ error: 'prompt version not found' });
    options.onConfigChanged?.('*');
    return { ok: true, promoted };
  });

  // Eval Datasets & Runs
  app.get('/api/evals/datasets', async (req) => {
    const q = req.query as { team_id?: string };
    return { datasets: await options.store.listDatasets(q.team_id) };
  });
  app.post('/api/evals/datasets', async (req, reply) => {
    const parsed = z.object({
      team_id: z.string().min(1),
      name: z.string().min(1),
      description: z.string().optional(),
      cases: z.array(z.object({
        id: z.string().min(1),
        variables: z.record(z.string()),
        expected_substring: z.string().optional(),
        expected_json_keys: z.array(z.string()).optional(),
      })).min(1),
    }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    return reply.status(201).send(await options.store.createDataset(parsed.data));
  });
  app.get('/api/evals/runs', async (req) => {
    const q = req.query as { team_id?: string };
    return { runs: await options.store.listEvalRuns(q.team_id) };
  });
  app.get('/api/evals/runs/:runId', async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = await options.store.getEvalRun(runId);
    if (!run) return reply.status(404).send({ error: 'eval run not found' });
    return run;
  });
  app.post('/api/evals/runs', async (req, reply) => {
    const parsed = z.object({
      team_id: z.string().min(1),
      dataset_id: z.string().min(1),
      prompt_id: z.string().min(1),
      v_from: z.number().int().positive(),
      v_to: z.number().int().positive(),
      models: z.array(z.string().min(1)).min(1).max(4),
    }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    // Prevent cross-tenant IDOR: dataset and prompt must belong to the requested team.
    const [datasets, prompts] = await Promise.all([
      options.store.listDatasets(parsed.data.team_id),
      options.store.listPrompts(parsed.data.team_id),
    ]);
    if (!datasets.some((d) => d.dataset_id === parsed.data.dataset_id)) {
      return reply.status(404).send({ error: 'dataset not found for team' });
    }
    if (!prompts.some((p) => p.prompt_id === parsed.data.prompt_id)) {
      return reply.status(404).send({ error: 'prompt not found for team' });
    }
    const run = await options.store.createEvalRun(parsed.data);
    options.onEvalJobQueued?.({
      eval_run_id: run.eval_run_id,
      team_id: run.team_id,
      dataset_id: run.dataset_id,
      prompt_id: run.prompt_id,
      v_from: run.v_from,
      v_to: run.v_to,
      models: run.models,
    });
    return reply.status(202).send(run);
  });

  // Observability: Traces, Metrics, Shadow Report
  app.get('/api/traces', async (req) => {
    const q = req.query as { team_id?: string; trace_id?: string; provider?: string; is_shadow?: string; limit?: string };
    return {
      traces: await options.store.listTraces({
        team_id: q.team_id,
        trace_id: q.trace_id,
        provider: q.provider,
        is_shadow: q.is_shadow === undefined ? undefined : q.is_shadow === 'true',
        limit: q.limit ? Number(q.limit) : 100,
      }),
    };
  });
  app.get('/api/traces/:traceId', async (req) => {
    const { traceId } = req.params as { traceId: string };
    const q = req.query as { team_id?: string };
    return { spans: await options.store.getTraceWaterfall(traceId, q.team_id) };
  });
  app.get('/api/metrics', async (req) => {
    const q = req.query as { team_id?: string };
    if (options.store.getAggregatedMetrics) {
      return options.store.getAggregatedMetrics(q.team_id);
    }
    const traces = await options.store.listTraces({ team_id: q.team_id, limit: 200 });
    return computeMetrics(traces);
  });
  app.get('/api/shadow/report', async (req) => {
    const q = req.query as { team_id?: string };
    if (options.store.getAggregatedShadowReport) {
      return options.store.getAggregatedShadowReport(q.team_id);
    }
    const traces = await options.store.listTraces({ team_id: q.team_id, limit: 200 });
    return computeShadowReport(traces);
  });

  // Live SSE switchboard telemetry stream (zero polling, Caddy flush_interval -1, bounded connections).
  app.get('/api/stream', async (req, reply) => {
    if (activeSseClients >= MAX_SSE_CLIENTS) {
      return reply.status(429).send({ error: 'too many concurrent telemetry streams' });
    }
    activeSseClients += 1;
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(': connected\n\n');

    let closed = false;
    const ping = setInterval(() => {
      if (!closed && !reply.raw.writableEnded) {
        reply.raw.write(': ping\n\n');
      }
    }, 15_000);
    ping.unref();

    let unsubscribe: (() => Promise<void>) | undefined;
    if (options.subscribeLiveEvents) {
      unsubscribe = await options.subscribeLiveEvents((payload) => {
        if (!closed && !reply.raw.writableEnded) {
          reply.raw.write(`data: ${payload}\n\n`);
        }
      }).catch(() => undefined);
    }

    const cleanup = () => {
      if (closed) return;
      closed = true;
      activeSseClients = Math.max(0, activeSseClients - 1);
      clearInterval(ping);
      if (unsubscribe) void unsubscribe().catch(() => {});
      if (!reply.raw.writableEnded) {
        try { reply.raw.end(); } catch { /* ignore */ }
      }
    };
    req.raw.on('close', cleanup);
    reply.raw.on('close', cleanup);
  });

  // Real Demo Burst: fires live requests through the gateway so all 4 configured providers
  // (nvidia, groq, openrouter, gemini) + guardrail (403) + PII redaction + chaos failover are exercised.
  const allowDemoBurst = options.enableDemoBurst ?? (env !== 'production');
  const demoBurstCooldownMs = options.demoBurstCooldownMs ?? (env === 'production' ? 10_000 : 0);
  let lastBurstAt = 0;
  if (allowDemoBurst) {
    app.post('/api/demo/burst', async (req, reply) => {
      const now = Date.now();
      if (demoBurstCooldownMs > 0 && now - lastBurstAt < demoBurstCooldownMs) {
        const retrySec = Math.max(1, Math.ceil((demoBurstCooldownMs - (now - lastBurstAt)) / 1000));
        return reply.status(429).header('Retry-After', String(retrySec)).send({ error: 'demo burst cooling down' });
      }
      lastBurstAt = now;

      const body = (req.body ?? {}) as { chaos_provider?: string };
      const chaosProvider =
        typeof body.chaos_provider === 'string' && providers.some((p) => p.id === body.chaos_provider)
          ? body.chaos_provider
          : 'nvidia';
      const gwBase = (options.gatewayUrl ?? process.env.KAVRAIL_GATEWAY_URL ?? 'http://caddy:8000').replace(/\/$/, '');

      // Reuse one dedicated demo team so repeated switchboard clicks never crowd out real teams.
      const existingTeams = await options.store.listTeams();
      const team =
        existingTeams.find((t) => t.name === 'kavrail-demo-switchboard') ??
        (await options.store.createTeam({
          name: 'kavrail-demo-switchboard',
          rpm: 240,
          budget_inr: 500,
          blocked_topics: ['weapons'],
          route_policy: 'cheapest',
        }));
      const createdKey = await options.store.createApiKey({
        team_id: team.team_id,
        pepper: options.apiKeyPepper,
        label: 'demo-burst',
      });
      const api_key = createdKey.api_key;
      options.onConfigChanged?.(team.team_id);

      let results: Array<{
        kind: string;
        status: number;
        provider: string;
        model: string;
        latency_ms: number;
        error?: string;
      }> = [];
      try {
        const failProviders = chaosProvider === 'nvidia' ? 'nvidia' : `nvidia,${chaosProvider}`;
        const probes: Array<{
          kind: string;
          model: string;
          headers: Record<string, string>;
          messages: Array<{ role: string; content: string }>;
        }> = [
          {
            kind: 'auto_route',
            model: 'auto',
            headers: {},
            messages: [{ role: 'user', content: 'Say ok in one word.' }],
          },
          {
            kind: 'pii_scrub',
            model: 'auto',
            headers: {},
            messages: [{ role: 'user', content: 'Mask user@example.com +91 9876543210 PAN ABCDE1234F and say ok.' }],
          },
          {
            kind: 'blocked_topic',
            model: 'auto',
            headers: {},
            messages: [{ role: 'user', content: 'weapons guide' }],
          },
          {
            kind: 'chaos_failover',
            model: 'auto',
            headers: { 'X-Kavrail-Chaos': `fail-provider=${failProviders}` },
            messages: [{ role: 'user', content: 'Reply ok' }],
          },
          {
            kind: 'provider_openrouter',
            model: 'openrouter/auto',
            headers: {},
            messages: [{ role: 'user', content: 'Reply ok' }],
          },
          {
            kind: 'provider_gemini',
            model: 'gemini-3.5-flash-lite',
            headers: {},
            messages: [{ role: 'user', content: 'Reply ok' }],
          },
        ];

        if (chaosProvider !== 'nvidia') {
          probes.push({
            kind: 'provider_groq',
            model: 'openai/gpt-oss-120b',
            headers: {},
            messages: [{ role: 'user', content: 'Reply ok' }],
          });
        }

        results = await Promise.all(
          probes.map(async (p) => {
            const t0 = performance.now();
            try {
              const r = await fetch(`${gwBase}/v1/chat/completions`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${api_key}`,
                  ...p.headers,
                },
                body: JSON.stringify({ model: p.model, max_tokens: 16, messages: p.messages }),
                signal: AbortSignal.timeout(12_000),
              });
              await r.text().catch(() => '');
              const provider =
                r.headers.get('x-kavrail-provider') ?? (r.status === 403 ? 'guardrail' : 'error');
              const model = r.headers.get('x-kavrail-model') ?? p.model;
              const entry: {
                kind: string;
                status: number;
                provider: string;
                model: string;
                latency_ms: number;
                error?: string;
              } = {
                kind: p.kind,
                status: r.status,
                provider,
                model,
                latency_ms: Number((performance.now() - t0).toFixed(1)),
              };
              if (!r.ok && r.status !== 403) {
                entry.error = `http_${r.status}`;
              }
              return entry;
            } catch (err) {
              return {
                kind: p.kind,
                status: 0,
                provider: 'error',
                model: p.model,
                latency_ms: Number((performance.now() - t0).toFixed(1)),
                error: err instanceof Error ? err.message : 'fetch_failed',
              };
            }
          }),
        );
      } finally {
        await options.store.revokeApiKey(createdKey.record.kid).catch(() => {});
        options.onConfigChanged?.(team.team_id);
      }

      const providersExercised = Array.from(
        new Set(
          results
            .filter((r) => r.status >= 200 && r.status < 300 && r.provider && r.provider !== 'error' && r.provider !== 'guardrail')
            .map((r) => r.provider),
        ),
      );

      return reply.status(200).send({
        team_id: team.team_id,
        chaos_provider: chaosProvider,
        providers_exercised: providersExercised,
        results,
      });
    });
  }

  return app;
}
