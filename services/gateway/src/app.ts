import crypto from 'crypto';
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyRequest,
  type FastifyReply,
} from 'fastify';
import { Agent, request as undiciRequest } from 'undici';
import { z } from 'zod';
import {
  ChatCompletionRequestSchema,
  type ChatCompletionRequest,
  calcCostMicroInr,
} from '@tomato/contracts';
import { SseEventParser } from './sse.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { buildChatCompletionsUrl, Router } from './router.js';
import {
  KeyStore,
  parseBearerKey,
  verifyApiKey,
  createAuthError,
  type StoredApiKey,
} from './auth.js';
import { Ledger, estimateWorstCaseMicro, estimateWorstCaseTokens } from './ledger.js';
import { TracePublisher } from './trace-publisher.js';
import {
  checkBlockedTopics,
  redactDeep,
  redactPiiText,
  StreamOverlapRedactor,
} from './pii-redactor.js';
import { validateJsonAgainstSchema } from './json-repair.js';
import {
  buildCacheScopeHash,
  shouldBypassCache,
  type SemanticCacheService,
} from './semantic-cache.js';
import { ShadowDispatcher } from './shadow.js';

const BODY_LIMIT = 2 * 1024 * 1024;
const MAX_RETRIES_PER_PROVIDER = 1;
const JITTER_MIN_MS = 50;
const JITTER_MAX_MS = 150;
const HEADERS_TIMEOUT_MS = 10_000;
const BODY_TIMEOUT_MS = 30_000;

export interface GatewayOptions {
  keyStore: KeyStore;
  apiKeyPepper: string;
  router: Router;
  breaker: CircuitBreaker;
  enableChaosHeader: boolean;
  headersTimeoutMs?: number;
  bodyTimeoutMs?: number;
  ledger?: Ledger;
  tracePublisher?: TracePublisher;
  semanticCache?: SemanticCacheService;
  shadowDispatcher?: ShadowDispatcher;
  promptResolver?: (promptRef: string, teamId: string, vars: Record<string, string>) => Promise<{ version: string; rendered: string } | null>;
}

interface FallbackEntry {
  provider: string;
  reason: string;
  chaos?: boolean;
}

function jitterDelay(minMs: number, maxMs: number): Promise<void> {
  const ms = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openAIError(message: string, type: string, code: string) {
  return { error: { message, type, code } };
}

function sanitizeTraceParent(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 128);
  return cleaned.length === 0 ? undefined : cleaned;
}

function writeDualHeaders(
  reply: FastifyReply,
  provider: string,
  model: string,
  fallbackChain: FallbackEntry[],
  extra: Record<string, string> = {},
): void {
  const chainStr = JSON.stringify(fallbackChain);
  reply
    .header('X-Kavrail-Provider', provider)
    .header('X-Kavrail-Model', model)
    .header('X-Kavrail-Fallback-Chain', chainStr)
    .header('X-Tomato-Provider', provider)
    .header('X-Tomato-Model', model)
    .header('X-Tomato-Fallback-Chain', chainStr);
  for (const [k, v] of Object.entries(extra)) {
    reply.header(k, v);
  }
}

function emitSyntheticSseJson(
  reply: FastifyReply,
  completionJson: Record<string, unknown>,
  headers: Record<string, string>,
): void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...headers,
  });
  const choices = Array.isArray(completionJson.choices) ? completionJson.choices : [];
  const first = (choices[0] ?? {}) as { message?: { role?: string; content?: string | null; tool_calls?: unknown }; finish_reason?: string | null };
  const chunk = {
    id: completionJson.id ?? `chatcmpl_${crypto.randomUUID()}`,
    object: 'chat.completion.chunk',
    created: completionJson.created ?? Math.floor(Date.now() / 1000),
    model: completionJson.model ?? 'auto',
    choices: [
      {
        index: 0,
        delta: {
          role: first.message?.role ?? 'assistant',
          content: first.message?.content ?? '',
          ...(first.message?.tool_calls ? { tool_calls: first.message.tool_calls } : {}),
        },
        finish_reason: first.finish_reason ?? 'stop',
      },
    ],
  };
  reply.raw.write(`data: ${JSON.stringify(chunk)}\n\n`);
  if (completionJson.usage) {
    reply.raw.write(
      `data: ${JSON.stringify({ id: chunk.id, object: 'chat.completion.chunk', created: chunk.created, model: chunk.model, choices: [], usage: completionJson.usage })}\n\n`,
    );
  }
  reply.raw.write('data: [DONE]\n\n');
  reply.raw.end();
}

interface ReqSummaryMeta {
  startMs: number;
  provider?: string;
  model?: string;
  errorCode?: string;
  logged: boolean;
}

function pushFallbackEntry(chain: FallbackEntry[], entry: FallbackEntry): void {
  const prev = chain[chain.length - 1];
  if (
    prev &&
    prev.provider === entry.provider &&
    prev.reason === entry.reason &&
    Boolean(prev.chaos) === Boolean(entry.chaos)
  ) {
    return;
  }
  chain.push(entry);
}

function getConfiguredProviderIds(router: Router): string[] {
  const seen = new Set<string>();
  for (const c of router.resolveCandidates({ model: 'auto' }, 'cheapest')) {
    seen.add(c.provider);
  }
  return Array.from(seen);
}

export function buildGatewayApp(options: GatewayOptions): FastifyInstance {
  const app = Fastify({
    logger: {
      level: process.env.VITEST ? 'silent' : (process.env.LOG_LEVEL ?? 'info'),
      redact: ['req.headers.authorization', 'req.headers["x-api-key"]', 'req.headers.cookie'],
    },
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: BODY_LIMIT,
  });
  const agent = new Agent({ connections: 64, keepAliveTimeout: 30_000, pipelining: 1 });
  const shadowDispatcher = options.shadowDispatcher ?? new ShadowDispatcher(8);
  const reqMetaMap = new WeakMap<FastifyRequest, ReqSummaryMeta>();
  const prom = {
    requests: 0,
    cacheHits: 0,
    piiRedacted: 0,
    chaosInjected: 0,
    blocked: 0,
    errors: 0,
  };

  const logRequestSummary = (request: FastifyRequest, statusCode: number): void => {
    const meta = reqMetaMap.get(request);
    if (meta?.logged) return;
    if (meta) meta.logged = true;
    const latencyMs = meta ? Math.round((performance.now() - meta.startMs) * 100) / 100 : 0;
    request.log.info(
      {
        method: request.method,
        url: request.url.split('?')[0] ?? request.url,
        statusCode,
        ...(meta?.provider ? { provider: meta.provider } : {}),
        ...(meta?.model ? { model: meta.model } : {}),
        latencyMs,
        ...(meta?.errorCode ? { errorCode: meta.errorCode } : {}),
      },
      'request completed',
    );
  };

  app.addHook('onRequest', async (request) => {
    reqMetaMap.set(request, { startMs: performance.now(), logged: false });
  });

  app.addHook('onResponse', async (request, reply) => {
    logRequestSummary(request, reply.statusCode);
  });

  app.addHook('onClose', () => {
    void agent.close();
  });

  app.get('/metrics', async (_req, reply) => {
    const configuredProviders = getConfiguredProviderIds(options.router);
    const breakers = options.breaker.getSnapshotFor(configuredProviders);
    const lines = [
      '# HELP kavrail_requests_total Total chat completion requests handled.',
      '# TYPE kavrail_requests_total counter',
      `kavrail_requests_total ${prom.requests}`,
      '# HELP kavrail_cache_hits_total Semantic cache hits served.',
      '# TYPE kavrail_cache_hits_total counter',
      `kavrail_cache_hits_total ${options.semanticCache?.hits ?? prom.cacheHits}`,
      '# HELP kavrail_cache_misses_total Semantic cache misses.',
      '# TYPE kavrail_cache_misses_total counter',
      `kavrail_cache_misses_total ${options.semanticCache?.misses ?? 0}`,
      '# HELP kavrail_cache_errors_total Semantic cache errors (fail-open).',
      '# TYPE kavrail_cache_errors_total counter',
      `kavrail_cache_errors_total ${options.semanticCache?.errors ?? 0}`,
      '# HELP kavrail_pii_redacted_total Redacted PII/secret spans across requests.',
      '# TYPE kavrail_pii_redacted_total counter',
      `kavrail_pii_redacted_total ${prom.piiRedacted}`,
      '# HELP kavrail_chaos_injected_total Chaos fault injections triggered.',
      '# TYPE kavrail_chaos_injected_total counter',
      `kavrail_chaos_injected_total ${prom.chaosInjected}`,
      '# HELP kavrail_blocked_total Requests blocked by topic policy.',
      '# TYPE kavrail_blocked_total counter',
      `kavrail_blocked_total ${prom.blocked}`,
      '# HELP kavrail_errors_total Requests returning HTTP >= 400.',
      '# TYPE kavrail_errors_total counter',
      `kavrail_errors_total ${prom.errors}`,
      '# HELP kavrail_dropped_traces_total Trace events dropped on Redis publish.',
      '# TYPE kavrail_dropped_traces_total counter',
      `kavrail_dropped_traces_total ${options.tracePublisher?.droppedCount ?? 0}`,
      '# HELP kavrail_shadow_sent_total Shadow mirror requests dispatched.',
      '# TYPE kavrail_shadow_sent_total counter',
      `kavrail_shadow_sent_total ${shadowDispatcher.sent}`,
      '# HELP kavrail_shadow_dropped_total Shadow mirror requests dropped at concurrency cap.',
      '# TYPE kavrail_shadow_dropped_total counter',
      `kavrail_shadow_dropped_total ${shadowDispatcher.dropped}`,
      '# HELP kavrail_breaker_state Provider circuit state (0=closed, 1=half_open, 2=open).',
      '# TYPE kavrail_breaker_state gauge',
      ...breakers.map(
        (b) => `kavrail_breaker_state{provider="${b.id.replace(/[^A-Za-z0-9_-]/g, '')}"} ${b.state === 'open' ? 2 : b.state === 'half_open' ? 1 : 0}`,
      ),
    ];
    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(lines.join('\n') + '\n');
  });

  app.get('/healthz', async () => {
    const configuredProviders = getConfiguredProviderIds(options.router);
    return {
      status: 'ok',
      service: 'kavrail-gateway',
      configured_providers: configuredProviders,
      providers: options.breaker.getSnapshotFor(configuredProviders),
      droppedTraces: options.tracePublisher?.droppedCount ?? 0,
      cache: options.semanticCache
        ? {
            hits: options.semanticCache.hits,
            misses: options.semanticCache.misses,
            errors: options.semanticCache.errors,
            hitRate: options.semanticCache.hitRate(),
          }
        : undefined,
      shadow: { sent: shadowDispatcher.sent, dropped: shadowDispatcher.dropped },
    };
  });

  app.post('/v1/chat/completions', async (request: FastifyRequest, reply: FastifyReply) => {
    const authHeader = request.headers.authorization as string | undefined;
    const parsedKey = parseBearerKey(authHeader);
    if (!parsedKey) {
      const meta = reqMetaMap.get(request);
      if (meta) meta.errorCode = 'invalid_api_key';
      return reply.status(401).send(createAuthError('Missing or malformed authorization header').body);
    }
    const stored: StoredApiKey | null = await options.keyStore.findByKid(parsedKey.kid);
    if (!stored || !verifyApiKey(parsedKey.rawKey, stored, options.apiKeyPepper)) {
      const meta = reqMetaMap.get(request);
      if (meta) meta.errorCode = 'invalid_api_key';
      return reply.status(401).send(createAuthError('Invalid API key').body);
    }

    let body: ChatCompletionRequest;
    try {
      body = ChatCompletionRequestSchema.parse(request.body);
    } catch (err) {
      const meta = reqMetaMap.get(request);
      if (meta) meta.errorCode = 'invalid_request_error';
      const message =
        err instanceof z.ZodError
          ? err.errors.map((e) => e.message).join(', ')
          : String(err);
      return reply.status(400).send(openAIError(message, 'invalid_request_error', '400'));
    }

    const policy = stored.routePolicy ?? 'cheapest';
    const requestId = crypto.randomUUID();
    const traceId = crypto.randomUUID();
    const traceParentRaw =
      request.headers['x-kavrail-trace-parent'] ?? request.headers['x-tomato-trace-parent'];
    const parentTraceId = sanitizeTraceParent(
      Array.isArray(traceParentRaw) ? traceParentRaw[0] : traceParentRaw,
    );
    const reqStart = performance.now();
    const upstreamMs = { value: 0 };
    const fallbackChain: FallbackEntry[] = [];
    let promptVersion: string | undefined;

    const publishTraceEvent = (args: {
      status_code: number;
      provider: string;
      resolvedModel: string;
      prompt_tokens: number;
      completion_tokens: number;
      actualMicro: bigint;
      cache_hit?: boolean;
      is_shadow?: boolean;
      pii_redacted_count: number;
      error_code?: string;
      fallbackChain?: FallbackEntry[];
      latencyMs?: number;
    }): void => {
      const totalLatencyMs = args.latencyMs ?? performance.now() - reqStart;
      const gatewayOverheadMs = Math.max(0, totalLatencyMs - (args.is_shadow ? 0 : upstreamMs.value));
      const chain = args.fallbackChain ?? fallbackChain;
      const chaosHit = chain.some((e) => e.chaos === true);
      if (!args.is_shadow) {
        const meta = reqMetaMap.get(request);
        if (meta) {
          meta.provider = args.provider;
          meta.model = args.resolvedModel;
          if (args.error_code) meta.errorCode = args.error_code;
        }
        prom.requests += 1;
        if (args.cache_hit) prom.cacheHits += 1;
        prom.piiRedacted += args.pii_redacted_count;
        if (chaosHit) prom.chaosInjected += 1;
        if (args.error_code === 'policy_violation') prom.blocked += 1;
        if (args.status_code >= 400) prom.errors += 1;
      }
      options.tracePublisher?.publish({
        event_id: crypto.randomUUID(),
        trace_id: traceId,
        ...(parentTraceId ? { parent_trace_id: parentTraceId } : {}),
        request_id: args.is_shadow ? `${requestId}:shadow` : requestId,
        team_id: stored.teamId,
        route_policy: policy,
        requested_model: body.model,
        resolved_model: args.resolvedModel,
        provider: args.provider,
        status_code: args.status_code,
        prompt_tokens: args.prompt_tokens,
        completion_tokens: args.completion_tokens,
        cost_micro_inr: Number(args.actualMicro),
        total_latency_ms: totalLatencyMs,
        gateway_overhead_ms: gatewayOverheadMs,
        cache_hit: args.cache_hit ?? false,
        fallback_chain: chain.map((e) => e.provider),
        chaos_injected: chain.some((e) => e.chaos === true),
        pii_redacted_count: args.pii_redacted_count,
        ...(promptVersion ? { prompt_version: promptVersion } : {}),
        is_shadow: args.is_shadow ?? false,
        ...(args.error_code ? { error_code: args.error_code } : {}),
        created_at: new Date().toISOString(),
      });
    };

    // Optional live prompt registry resolution (zero-deploy Promote support).
    let workingMessages = body.messages;
    const promptRefRaw = request.headers['x-kavrail-prompt'] ?? request.headers['x-tomato-prompt'];
    const promptRef = Array.isArray(promptRefRaw) ? promptRefRaw[0] : promptRefRaw;
    if (promptRef && options.promptResolver) {
      const rawVarsHeader =
        request.headers['x-kavrail-prompt-vars'] ?? request.headers['x-tomato-prompt-vars'];
      const rawVars = Array.isArray(rawVarsHeader) ? rawVarsHeader[0] : rawVarsHeader;
      let vars: Record<string, string> = {};
      if (typeof rawVars === 'string') {
        try {
          const parsedVars: unknown = JSON.parse(rawVars);
          if (parsedVars && typeof parsedVars === 'object' && !Array.isArray(parsedVars)) {
            for (const [k, v] of Object.entries(parsedVars as Record<string, unknown>)) {
              if (typeof v === 'string') {
                // eslint-disable-next-line no-control-regex
                vars[k] = v.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 2000);
              }
            }
          }
        } catch {
          vars = {};
        }
      }
      try {
        const resolved = await options.promptResolver(promptRef, stored.teamId, vars);
        if (resolved) {
          promptVersion = resolved.version;
          workingMessages = [{ role: 'system', content: resolved.rendered }, ...workingMessages];
        }
      } catch {
        // Fail-open if prompt lookup errors so chat traffic stays up.
      }
    }

    // M5: Blocked-topics policy BEFORE upstream or cache lookup.
    const matchedTopic = checkBlockedTopics(workingMessages, stored.blockedTopics ?? []);
    if (matchedTopic) {
      publishTraceEvent({
        status_code: 403,
        provider: 'guardrail',
        resolvedModel: body.model,
        prompt_tokens: 0,
        completion_tokens: 0,
        actualMicro: 0n,
        pii_redacted_count: 0,
        error_code: 'policy_violation',
      });
      return reply
        .status(403)
        .send(openAIError(`Request blocked by topic policy: ${matchedTopic}`, 'policy_violation', 'blocked_topic'));
    }

    // M5: Fail-closed PII & secret redaction BEFORE embedding, upstream, shadow tee, or traces.
    const piiEnabled = (stored.piiMode ?? 'redact') !== 'off';
    const redacted = piiEnabled
      ? redactDeep(workingMessages)
      : { value: workingMessages, count: 0 };
    const safeMessages = redacted.value;
    const piiCount = redacted.count;

    // Parse chaos header (accepts Kavrail primary + legacy Tomato hackathon header).
    let chaosProviders: string[] = [];
    if (options.enableChaosHeader) {
      const chaosRaw = request.headers['x-kavrail-chaos'] ?? request.headers['x-tomato-chaos'];
      const chaosStr = Array.isArray(chaosRaw) ? chaosRaw[0] : chaosRaw;
      if (chaosStr) {
        const match = chaosStr.match(/^fail-provider=([^,]+(?:,[^,]+)*)$/);
        if (match) {
          chaosProviders = (match[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        }
      }
    }

    // M4: Team-scoped semantic cache lookup (post-PII redaction, fail-open).
    // Never cache when piiMode is 'off' so unredacted answers cannot leak after re-enabling redaction.
    const cacheable =
      Boolean(options.semanticCache) &&
      piiEnabled &&
      !shouldBypassCache(body, request.headers as Record<string, string | string[] | undefined>) &&
      chaosProviders.length === 0;
    const scopeHash = cacheable
      ? buildCacheScopeHash({
          modelScope: `${policy}:${body.model}`,
          promptVersion: promptVersion ?? null,
          schemaHash: body.response_format
            ? crypto.createHash('sha256').update(JSON.stringify(body.response_format)).digest('hex')
            : null,
          toolSig: body.tools?.length
            ? crypto.createHash('sha256').update(JSON.stringify(body.tools)).digest('hex')
            : null,
          temperatureBucket: typeof body.temperature === 'number' ? body.temperature.toFixed(1) : 'default',
          piiMode: piiEnabled ? 'redact' : 'off',
          embeddingModel: options.semanticCache?.embeddingModel ?? 'default',
        })
      : '';
    const redactedPromptText = JSON.stringify(safeMessages);
    let cachedEmbedding: number[] | undefined;

    if (cacheable && options.semanticCache) {
      const embedT0 = performance.now();
      const lookupRes = await options.semanticCache.getWithEmbedding(stored.teamId, scopeHash, redactedPromptText);
      // External embedding HTTP call time is not gateway CPU overhead.
      upstreamMs.value += performance.now() - embedT0;
      cachedEmbedding = lookupRes.embedding;
      const hit = lookupRes.hit;
      if (hit) {
        const hitProvider = 'semantic-cache';
        const hitModel = String(hit.model ?? body.model);
        publishTraceEvent({
          status_code: 200,
          provider: hitProvider,
          resolvedModel: hitModel,
          prompt_tokens: 0,
          completion_tokens: 0,
          actualMicro: 0n,
          cache_hit: true,
          pii_redacted_count: piiCount,
        });
        const hitHeaders: Record<string, string> = {
          'X-Kavrail-Cache': 'HIT',
          'X-Tomato-Cache': 'HIT',
          'X-Kavrail-Provider': hitProvider,
          'X-Tomato-Provider': hitProvider,
          'X-Kavrail-Model': hitModel,
          'X-Tomato-Model': hitModel,
          'X-Kavrail-Fallback-Chain': '[]',
          'X-Tomato-Fallback-Chain': '[]',
        };
        if (body.stream === true) {
          emitSyntheticSseJson(reply, hit, hitHeaders);
          logRequestSummary(request, 200);
          return;
        }
        writeDualHeaders(reply, hitProvider, hitModel, [], { 'X-Kavrail-Cache': 'HIT', 'X-Tomato-Cache': 'HIT' });
        return reply.send(hit);
      }
    }

    let onClientClosedResolver: (() => void) | null = null;
    const clientClosed = new Promise<void>((resolve) => {
      onClientClosedResolver = () => {
        if (!reply.raw.writableEnded) resolve();
      };
      reply.raw.on('close', onClientClosedResolver);
    });
    const cleanupClientClosed = (): void => {
      if (onClientClosedResolver) {
        reply.raw.removeListener('close', onClientClosedResolver);
        onClientClosedResolver = null;
      }
    };

    const candidates = options.router.resolveCandidates(
      { model: body.model, tools: body.tools, stream: body.stream },
      policy,
    );

    const schemaFormat =
      body.response_format?.type === 'json_schema' ? body.response_format.json_schema.schema : undefined;
    // Buffer internally when json_schema repair is active so SSE framing never corrupts (L-012).
    const forceUpstreamNonStream = Boolean(schemaFormat);

    // Helper: fire-and-forget shadow tee (G3) — pre-redacted, zero tools, zero retries.
    const maybeDispatchShadow = (): void => {
      if (
        !stored.shadowEnabled ||
        !stored.shadowProvider ||
        !(stored.shadowSampleRate && Math.random() < stored.shadowSampleRate)
      ) {
        return;
      }
      const shadowCand = options.router
        .resolveCandidates({ model: 'auto' }, policy, [stored.shadowProvider])
        .find((c) => c.allowedForShadow === true && options.breaker.isAvailable(c.provider));
      if (!shadowCand) return;
      shadowDispatcher.dispatch(async () => {
        const sStart = performance.now();
        const url = buildChatCompletionsUrl(shadowCand.baseUrl);
        const sRes = await undiciRequest(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(shadowCand.apiKey ? { Authorization: `Bearer ${shadowCand.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: shadowCand.model,
            messages: safeMessages,
            stream: false,
            ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
          }),
          dispatcher: agent,
          headersTimeout: options.headersTimeoutMs ?? HEADERS_TIMEOUT_MS,
          bodyTimeout: options.bodyTimeoutMs ?? BODY_TIMEOUT_MS,
        });
        if (sRes.statusCode >= 200 && sRes.statusCode < 300) {
          const sj = (await sRes.body.json()) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
          const pt = sj.usage?.prompt_tokens ?? 0;
          const ct = sj.usage?.completion_tokens ?? 0;
          const cost = calcCostMicroInr(pt, ct, shadowCand.inputMicroInrPer1m ?? 0, shadowCand.outputMicroInrPer1m ?? 0);
          publishTraceEvent({
            status_code: 200,
            provider: shadowCand.provider,
            resolvedModel: shadowCand.model,
            prompt_tokens: pt,
            completion_tokens: ct,
            actualMicro: cost,
            is_shadow: true,
            pii_redacted_count: piiCount,
            latencyMs: performance.now() - sStart,
            fallbackChain: [],
          });
        } else {
          await sRes.body.dump().catch(() => sRes.body.destroy());
          publishTraceEvent({
            status_code: sRes.statusCode,
            provider: shadowCand.provider,
            resolvedModel: shadowCand.model,
            prompt_tokens: 0,
            completion_tokens: 0,
            actualMicro: 0n,
            is_shadow: true,
            pii_redacted_count: piiCount,
            error_code: `http_${sRes.statusCode}`,
            latencyMs: performance.now() - sStart,
            fallbackChain: [],
          });
        }
      });
    };

    let reservedLease: { teamId: string; reservedMicro: bigint } | null = null;
    let lastProvider = '';
    let lastResolvedModel = body.model;

    for (const candidate of candidates) {
      const { provider, model: candidateModel, baseUrl, apiKey } = candidate;
      lastProvider = provider;
      lastResolvedModel = candidateModel;

      if (chaosProviders.includes(provider)) {
        pushFallbackEntry(fallbackChain, { provider, reason: 'chaos_injected', chaos: true });
        continue;
      }
      if (!options.breaker.canAttempt(provider)) {
        pushFallbackEntry(fallbackChain, { provider, reason: 'circuit_open', chaos: false });
        continue;
      }

      // M3: Reserve worst-case across ALL eligible candidates (prevents free->paid bypass).
      // Use read-only isAvailable() so we never stamp half_open probes on unattempted candidates
      // and never skip the current candidate's own price after canAttempt() claimed its probe.
      if (options.ledger && !reservedLease) {
        let worstCaseMicro = 0n;
        for (const c of candidates) {
          if (
            chaosProviders.includes(c.provider) ||
            (c.provider !== provider && !options.breaker.isAvailable(c.provider))
          ) {
            continue;
          }
          const multiplier = schemaFormat ? 2n : 1n; // account for up to 1 repair retry
          const cost =
            estimateWorstCaseMicro(
              safeMessages,
              body.max_tokens,
              c.inputMicroInrPer1m ?? 0,
              c.outputMicroInrPer1m ?? 0,
            ) * multiplier;
          if (cost > worstCaseMicro) worstCaseMicro = cost;
        }
        const multiplier = schemaFormat ? 2n : 1n; // account for up to 1 repair retry
        const worstCaseTokens =
          estimateWorstCaseTokens(safeMessages, body.max_tokens) * multiplier +
          (schemaFormat ? 128n : 0n);
        let reserve: Awaited<ReturnType<Ledger['reserve']>>;
        try {
          reserve = await options.ledger.reserve({
            requestId,
            kid: parsedKey.kid,
            teamId: stored.teamId,
            worstCaseMicro,
            worstCaseTokens,
            rpmLimit: stored.rpmLimit,
            budgetMicroInr: stored.budgetMicroInr,
            tokenBudget: stored.tokenBudget,
          });
        } catch (err) {
          options.breaker.releaseProbe(provider);
          cleanupClientClosed();
          throw err;
        }
        if (!reserve.ok) {
          options.breaker.releaseProbe(provider);
          cleanupClientClosed();
          publishTraceEvent({
            status_code: 429,
            provider,
            resolvedModel: candidateModel,
            prompt_tokens: Math.ceil(JSON.stringify(safeMessages).length / 3),
            completion_tokens: body.max_tokens ?? 1024,
            actualMicro: 0n,
            pii_redacted_count: piiCount,
            error_code: reserve.reason,
            fallbackChain: [...fallbackChain, { provider, reason: reserve.reason }],
          });
          return reply
            .status(429)
            .header('Retry-After', String(reserve.retryAfterSec))
            .send(
              openAIError(
                reserve.reason === 'token_budget_exceeded'
                  ? 'team token budget exceeded'
                  : reserve.reason === 'budget_exceeded'
                    ? 'team budget exceeded'
                    : 'rate limit exceeded',
                'rate_limit_exceeded',
                reserve.reason,
              ),
            );
        }
        reservedLease = { teamId: stored.teamId, reservedMicro: worstCaseMicro };
      }

      const clientAbortedRef = { value: false };
      for (let attempt = 0; attempt <= MAX_RETRIES_PER_PROVIDER; attempt++) {
        if (attempt > 0) await jitterDelay(JITTER_MIN_MS, JITTER_MAX_MS);

        const abortController = new AbortController();
        const attemptT0 = performance.now();
        const onClientClose = () => {
          if (!reply.raw.writableEnded) abortController.abort();
        };
        reply.raw.on('close', onClientClose);

        const buildPayload = (messagesToSend: unknown[], forceNonStream: boolean) =>
          JSON.stringify({
            model: candidateModel,
            messages: messagesToSend,
            ...(body.tools !== undefined ? { tools: body.tools } : {}),
            stream: forceNonStream ? false : Boolean(body.stream),
            ...(!forceNonStream && body.stream_options !== undefined ? { stream_options: body.stream_options } : {}),
            ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
            ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
            ...(body.response_format !== undefined ? { response_format: body.response_format } : {}),
            ...(body.tool_choice !== undefined ? { tool_choice: body.tool_choice } : {}),
          });

        try {
          const upstreamUrl = buildChatCompletionsUrl(baseUrl);
          const res = await undiciRequest(upstreamUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
              ...(!forceUpstreamNonStream && body.stream === true ? { Accept: 'text/event-stream' } : {}),
            },
            body: buildPayload(safeMessages, forceUpstreamNonStream),
            dispatcher: agent,
            headersTimeout: options.headersTimeoutMs ?? HEADERS_TIMEOUT_MS,
            bodyTimeout: options.bodyTimeoutMs ?? BODY_TIMEOUT_MS,
            signal: abortController.signal,
          });
          reply.raw.removeListener('close', onClientClose);

          if (res.statusCode < 200 || res.statusCode >= 300) {
            request.log.warn(
              {
                provider,
                model: candidateModel,
                upstreamStatus: res.statusCode,
                code: `http_${res.statusCode}`,
                message: `upstream returned HTTP ${res.statusCode}`,
              },
              'upstream non-2xx response',
            );
            if (res.statusCode === 400 && fallbackChain.length === 0) {
              let errorBody: unknown;
              try {
                errorBody = await res.body.json();
              } catch {
                errorBody = openAIError('invalid request', 'invalid_request_error', '400');
              }
              if (options.ledger && reservedLease) {
                await options.ledger.settle(requestId, 0n, reservedLease.teamId, false);
              }
              options.breaker.releaseProbe(provider);
              publishTraceEvent({
                status_code: 400,
                provider,
                resolvedModel: candidateModel,
                prompt_tokens: Math.ceil(JSON.stringify(safeMessages).length / 3),
                completion_tokens: 0,
                actualMicro: 0n,
                pii_redacted_count: piiCount,
                error_code: 'http_400',
              });
              cleanupClientClosed();
              return reply.status(400).send(errorBody);
            }
            await res.body.dump().catch(() => res.body.destroy());
            upstreamMs.value += performance.now() - attemptT0;
            if ((res.statusCode === 429 || res.statusCode >= 500) && attempt < MAX_RETRIES_PER_PROVIDER) {
              continue;
            }
            if (res.statusCode === 400 || res.statusCode === 401) {
              options.breaker.releaseProbe(provider);
            } else {
              options.breaker.recordFailure(provider);
            }
            pushFallbackEntry(fallbackChain, { provider, reason: `http_${res.statusCode}` });
            break;
          }

          if (forceUpstreamNonStream || body.stream !== true) {
            let json = (await res.body.json()) as Record<string, unknown>;
            upstreamMs.value += performance.now() - attemptT0;
            const usage0 = (json.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
            let totalPromptTokens =
              typeof usage0.prompt_tokens === 'number'
                ? usage0.prompt_tokens
                : Math.ceil(JSON.stringify(safeMessages).length / 3);
            let totalCompletionTokens =
              typeof usage0.completion_tokens === 'number' ? usage0.completion_tokens : 0;

            // M5: JSON-schema validation with at most 1 metered repair retry.
            let repairBuffered = false;
            let jsonValidHeader: string | undefined;
            if (schemaFormat) {
              const firstChoices = (json.choices ?? []) as Array<{ message?: { content?: string | null } }>;
              const rawContent = String(firstChoices[0]?.message?.content ?? '');
              let check = validateJsonAgainstSchema(rawContent, schemaFormat);
              jsonValidHeader = String(check.ok);
              if (!check.ok) {
                const repairT0 = performance.now();
                const repairMessages = [
                  ...safeMessages,
                  { role: 'assistant', content: rawContent },
                  {
                    role: 'user',
                    content: `Your previous response did not match the required JSON schema (${check.error}). Return ONLY valid JSON matching the schema.`,
                  },
                ];
                reply.raw.on('close', onClientClose);
                try {
                  const rRes = await undiciRequest(upstreamUrl, {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
                    },
                    body: buildPayload(repairMessages, true),
                    dispatcher: agent,
                    headersTimeout: options.headersTimeoutMs ?? HEADERS_TIMEOUT_MS,
                    bodyTimeout: options.bodyTimeoutMs ?? BODY_TIMEOUT_MS,
                    signal: abortController.signal,
                  });
                  upstreamMs.value += performance.now() - repairT0;
                  if (rRes.statusCode >= 200 && rRes.statusCode < 300) {
                    json = (await rRes.body.json()) as Record<string, unknown>;
                    const rUsage = (json.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
                    totalPromptTokens += typeof rUsage.prompt_tokens === 'number' ? rUsage.prompt_tokens : 0;
                    totalCompletionTokens += typeof rUsage.completion_tokens === 'number' ? rUsage.completion_tokens : 0;
                    const repairedChoices = (json.choices ?? []) as Array<{ message?: { content?: string | null } }>;
                    check = validateJsonAgainstSchema(String(repairedChoices[0]?.message?.content ?? ''), schemaFormat);
                    jsonValidHeader = String(check.ok);
                  } else {
                    await rRes.body.dump().catch(() => rRes.body.destroy());
                  }
                } catch {
                  // Keep original response on repair transport/parse failure to avoid re-running the whole provider loop.
                  upstreamMs.value += performance.now() - repairT0;
                } finally {
                  reply.raw.removeListener('close', onClientClose);
                }
              }
              repairBuffered = body.stream === true;
            }

            // Redact outbound assistant JSON before cache/client when PII mode active.
            const safeOut = piiEnabled ? redactDeep(json) : { value: json, count: 0 };
            json = safeOut.value;
            const totalPii = piiCount + safeOut.count;

            options.breaker.recordSuccess(provider);
            pushFallbackEntry(fallbackChain, { provider, reason: 'http_200' });
            const actualMicro = calcCostMicroInr(
              totalPromptTokens,
              totalCompletionTokens,
              candidate.inputMicroInrPer1m ?? 0,
              candidate.outputMicroInrPer1m ?? 0,
            );
            if (options.ledger && reservedLease) {
              await options.ledger.settle(
                requestId,
                actualMicro,
                reservedLease.teamId,
                false,
                BigInt(totalPromptTokens + totalCompletionTokens),
              );
            }
            if (cacheable && options.semanticCache) {
              void options.semanticCache.set(stored.teamId, scopeHash, redactedPromptText, json, cachedEmbedding);
            }
            publishTraceEvent({
              status_code: 200,
              provider,
              resolvedModel: candidateModel,
              prompt_tokens: totalPromptTokens,
              completion_tokens: totalCompletionTokens,
              actualMicro,
              pii_redacted_count: totalPii,
            });
            maybeDispatchShadow();
            cleanupClientClosed();

            if (repairBuffered) {
              const chainStr = JSON.stringify(fallbackChain);
              emitSyntheticSseJson(reply, json, {
                'X-Kavrail-Provider': provider,
                'X-Tomato-Provider': provider,
                'X-Kavrail-Model': candidateModel,
                'X-Tomato-Model': candidateModel,
                'X-Kavrail-Fallback-Chain': chainStr,
                'X-Tomato-Fallback-Chain': chainStr,
                'X-Kavrail-Cost-Micro-Inr': actualMicro.toString(),
                'X-Kavrail-Json-Repair-Buffered': 'true',
                'X-Tomato-Json-Repair-Buffered': 'true',
                ...(jsonValidHeader ? { 'X-Kavrail-Json-Valid': jsonValidHeader } : {}),
              });
              logRequestSummary(request, 200);
              return;
            }

            writeDualHeaders(reply, provider, candidateModel, fallbackChain, {
              'X-Kavrail-Cache': 'MISS',
              'X-Tomato-Cache': 'MISS',
              'X-Kavrail-Cost-Micro-Inr': actualMicro.toString(),
              ...(jsonValidHeader ? { 'X-Kavrail-Json-Valid': jsonValidHeader } : {}),
            });
            return reply.send(json);
          }

          const streamResult = await handleUpstreamStream({
            reply,
            res,
            abortController,
            onClientClose,
            provider,
            model: candidateModel,
            fallbackChain,
            clientClosed,
            clientAbortedRef,
            ledger: options.ledger,
            tracePublisher: options.tracePublisher,
            requestId,
            traceId,
            teamId: stored.teamId,
            routePolicy: policy,
            requestedModel: body.model,
            resolvedModel: candidateModel,
            messages: safeMessages,
            inputMicroInrPer1m: candidate.inputMicroInrPer1m ?? 0,
            outputMicroInrPer1m: candidate.outputMicroInrPer1m ?? 0,
            parentTraceId,
            upstreamMsRef: upstreamMs,
            upstreamStartMs: attemptT0,
            reqStart,
            piiEnabled,
            inboundPiiCount: piiCount,
            promptVersion,
          });
          cleanupClientClosed();
          const meta = reqMetaMap.get(request);
          if (meta) {
            meta.provider = provider;
            meta.model = candidateModel;
            if (streamResult.statusCode >= 400) {
              meta.errorCode = streamResult.statusCode === 499 ? 'client_aborted' : 'stream_failed';
            }
          }
          logRequestSummary(request, streamResult.statusCode);
          if (clientAbortedRef.value) {
            options.breaker.releaseProbe(provider);
          } else if (streamResult.statusCode >= 500) {
            options.breaker.recordFailure(provider);
          } else {
            options.breaker.recordSuccess(provider);
            maybeDispatchShadow();
          }
          return;
        } catch (err) {
          reply.raw.removeListener('close', onClientClose);
          abortController.abort();
          upstreamMs.value += performance.now() - attemptT0;
          if (reply.raw.destroyed || clientAbortedRef.value) {
            options.breaker.releaseProbe(provider);
            if (options.ledger && reservedLease) {
              await options.ledger.settle(requestId, 0n, reservedLease.teamId, false);
            }
            cleanupClientClosed();
            publishTraceEvent({
              status_code: 499,
              provider,
              resolvedModel: candidateModel,
              prompt_tokens: Math.ceil(JSON.stringify(safeMessages).length / 3),
              completion_tokens: 0,
              actualMicro: 0n,
              pii_redacted_count: piiCount,
              error_code: 'client_aborted',
            });
            return;
          }
          const errObj = err instanceof Error ? err : new Error(String(err));
          const errCode = (errObj as { code?: string }).code ?? 'upstream_timeout';
          request.log.warn(
            {
              provider,
              model: candidateModel,
              upstreamStatus: 504,
              code: errCode,
              message: redactPiiText(errObj.message).text.slice(0, 200),
            },
            'upstream request failed',
          );
          if (attempt < MAX_RETRIES_PER_PROVIDER) continue;
          pushFallbackEntry(fallbackChain, { provider, reason: 'timeout' });
          options.breaker.recordFailure(provider);
          break;
        }
      }
    }

    if (options.ledger && reservedLease) {
      await options.ledger.settle(requestId, 0n, reservedLease.teamId, false);
    }
    cleanupClientClosed();
    publishTraceEvent({
      status_code: 503,
      provider: lastProvider,
      resolvedModel: lastResolvedModel,
      prompt_tokens: Math.ceil(JSON.stringify(safeMessages).length / 3),
      completion_tokens: body.max_tokens ?? 1024,
      actualMicro: 0n,
      pii_redacted_count: piiCount,
      error_code: 'all_providers_failed',
    });
    return reply.status(503).send(openAIError('All providers failed', 'service_unavailable', 'all_providers_failed'));
  });
  return app;
}

async function handleUpstreamStream(args: {
  reply: FastifyReply;
  res: Awaited<ReturnType<typeof undiciRequest>>;
  abortController: AbortController;
  onClientClose: () => void;
  provider: string;
  model: string;
  fallbackChain: FallbackEntry[];
  clientClosed: Promise<void>;
  clientAbortedRef: { value: boolean };
  ledger?: Ledger;
  tracePublisher?: TracePublisher;
  requestId: string;
  traceId: string;
  teamId: string;
  routePolicy: string;
  requestedModel: string;
  resolvedModel: string;
  messages: ChatCompletionRequest['messages'];
  inputMicroInrPer1m: number;
  outputMicroInrPer1m: number;
  parentTraceId?: string;
  upstreamMsRef: { value: number };
  upstreamStartMs: number;
  reqStart: number;
  piiEnabled: boolean;
  inboundPiiCount: number;
  promptVersion?: string;
}): Promise<{ statusCode: number }> {
  const { reply, res, abortController, onClientClose, provider, model, fallbackChain, clientClosed, clientAbortedRef } = args;
  reply.hijack();
  const chainStr = JSON.stringify(fallbackChain);
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Kavrail-Provider': provider,
    'X-Kavrail-Model': model,
    'X-Kavrail-Fallback-Chain': chainStr,
    'X-Tomato-Provider': provider,
    'X-Tomato-Model': model,
    'X-Tomato-Fallback-Chain': chainStr,
  });

  const parser = new SseEventParser();
  const overlap = new StreamOverlapRedactor(512);
  const reasoningOverlap = new StreamOverlapRedactor(512);
  const toolArgOverlaps = new Map<number, StreamOverlapRedactor>();
  let extraSseRedacted = 0;
  let doneSent = false;
  let contentChars = 0;
  let capturedUsage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  let lastMeta: { id?: string; created?: number; model?: string } = {};

  const getSseRedactedCount = (): number => {
    let total = extraSseRedacted + overlap.redactedCount + reasoningOverlap.redactedCount;
    for (const r of toolArgOverlaps.values()) total += r.redactedCount;
    return total;
  };

  const writeRaw = (payload: string): void => {
    if (reply.raw.writableEnded) return;
    reply.raw.write(`data: ${payload}\n\n`);
    if (payload.trim() === '[DONE]') doneSent = true;
  };

  const writeSafeContent = (content: string): void => {
    if (!content) return;
    contentChars += content.length;
    const chunk = {
      id: lastMeta.id ?? `chatcmpl_${crypto.randomUUID()}`,
      object: 'chat.completion.chunk',
      created: lastMeta.created ?? Math.floor(Date.now() / 1000),
      model: lastMeta.model ?? model,
      choices: [{ index: 0, delta: { content }, finish_reason: null }],
    };
    writeRaw(JSON.stringify(chunk));
  };

  const writeSafeReasoning = (reasoningContent: string): void => {
    if (!reasoningContent) return;
    contentChars += reasoningContent.length;
    const chunk = {
      id: lastMeta.id ?? `chatcmpl_${crypto.randomUUID()}`,
      object: 'chat.completion.chunk',
      created: lastMeta.created ?? Math.floor(Date.now() / 1000),
      model: lastMeta.model ?? model,
      choices: [{ index: 0, delta: { reasoning_content: reasoningContent }, finish_reason: null }],
    };
    writeRaw(JSON.stringify(chunk));
  };

  const writeSafeToolArgs = (index: number, argsText: string): void => {
    if (!argsText) return;
    const chunk = {
      id: lastMeta.id ?? `chatcmpl_${crypto.randomUUID()}`,
      object: 'chat.completion.chunk',
      created: lastMeta.created ?? Math.floor(Date.now() / 1000),
      model: lastMeta.model ?? model,
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index, function: { arguments: argsText } }],
          },
          finish_reason: null,
        },
      ],
    };
    writeRaw(JSON.stringify(chunk));
  };

  const flushAllOverlaps = (): void => {
    writeSafeReasoning(reasoningOverlap.flush());
    for (const [idx, r] of toolArgOverlaps) {
      writeSafeToolArgs(idx, r.flush());
    }
    writeSafeContent(overlap.flush());
  };

  const processEventData = (raw: string): void => {
    if (raw.trim() === '[DONE]') {
      if (args.piiEnabled) flushAllOverlaps();
      writeRaw('[DONE]');
      return;
    }
    if (!args.piiEnabled) {
      try {
        const parsed = JSON.parse(raw) as { choices?: Array<{ delta?: { content?: string | null } }> };
        for (const c of parsed.choices ?? []) {
          if (typeof c.delta?.content === 'string') contentChars += c.delta.content.length;
        }
      } catch {
        contentChars += raw.length;
      }
      writeRaw(raw);
      return;
    }
    try {
      interface SseToolCallDelta {
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
        [key: string]: unknown;
      }
      const parsed = JSON.parse(raw) as {
        id?: string;
        created?: number;
        model?: string;
        choices?: Array<{
          delta?: {
            role?: string;
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: SseToolCallDelta[];
          };
          finish_reason?: string | null;
        }>;
      };
      if (parsed.id) lastMeta = { id: parsed.id, created: parsed.created, model: parsed.model };
      const hasUsage = 'usage' in parsed && parsed.usage !== null && parsed.usage !== undefined;
      const chunkHasBoundary =
        hasUsage || (parsed.choices ?? []).some((c) => Boolean(c.finish_reason));
      let hasToolCallsInChunk = false;
      let flushedContentIntoChoice = false;
      let flushedReasoningIntoChoice = false;
      const flushedToolIdxs = new Set<number>();
      let hasEmitData = chunkHasBoundary;

      for (const choice of parsed.choices ?? []) {
        const delta = choice.delta;
        if (!delta) continue;
        if (delta.role) hasEmitData = true;

        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          contentChars += delta.reasoning_content.length;
          if (!chunkHasBoundary) {
            const safeRc = reasoningOverlap.push(delta.reasoning_content);
            if (safeRc) {
              delta.reasoning_content = safeRc;
              hasEmitData = true;
            } else {
              delete delta.reasoning_content;
            }
          } else {
            delta.reasoning_content =
              reasoningOverlap.push(delta.reasoning_content) + reasoningOverlap.flush();
            flushedReasoningIntoChoice = true;
            hasEmitData = true;
          }
        }

        if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
          hasToolCallsInChunk = true;
          const keptCalls: SseToolCallDelta[] = [];
          for (let idx = 0; idx < delta.tool_calls.length; idx++) {
            const tc = delta.tool_calls[idx];
            if (!tc || typeof tc !== 'object') continue;
            const tcIdx = typeof tc.index === 'number' ? tc.index : idx;
            const { function: fn, ...rest } = tc;
            const redactedRest = redactDeep(rest);
            extraSseRedacted += redactedRest.count;
            const outTc: SseToolCallDelta = { ...redactedRest.value };
            if (fn && typeof fn === 'object') {
              const { arguments: fnArgs, ...fnRest } = fn;
              const redactedFnRest = redactDeep(fnRest);
              extraSseRedacted += redactedFnRest.count;
              const outFn: { name?: string; arguments?: string; [k: string]: unknown } = {
                ...redactedFnRest.value,
              };
              if (typeof fnArgs === 'string' && fnArgs.length > 0) {
                let r = toolArgOverlaps.get(tcIdx);
                if (!r) {
                  r = new StreamOverlapRedactor(512);
                  toolArgOverlaps.set(tcIdx, r);
                }
                if (!chunkHasBoundary) {
                  const safeArgs = r.push(fnArgs);
                  if (safeArgs) outFn.arguments = safeArgs;
                } else {
                  const flushedArgs = r.push(fnArgs) + r.flush();
                  if (flushedArgs) outFn.arguments = flushedArgs;
                  flushedToolIdxs.add(tcIdx);
                }
              }
              if (Object.keys(outFn).length > 0) {
                outTc.function = outFn;
              }
            }
            const hasMetadata =
              outTc.id !== undefined ||
              outTc.type !== undefined ||
              Boolean(outTc.function?.name) ||
              Boolean(outTc.function?.arguments);
            if (hasMetadata) {
              keptCalls.push(outTc);
              hasEmitData = true;
            }
          }
          if (keptCalls.length > 0) {
            delta.tool_calls = keptCalls;
          } else {
            delete delta.tool_calls;
          }
        }

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          contentChars += delta.content.length;
          if (!chunkHasBoundary && !hasToolCallsInChunk) {
            const safe = overlap.push(delta.content);
            if (safe) {
              delta.content = safe;
              hasEmitData = true;
            } else {
              delete delta.content;
            }
          } else {
            delta.content = overlap.push(delta.content) + overlap.flush();
            flushedContentIntoChoice = true;
            hasEmitData = true;
          }
        }
      }

      if (hasToolCallsInChunk && !flushedContentIntoChoice) {
        writeSafeContent(overlap.flush());
      }
      if (chunkHasBoundary) {
        if (!flushedReasoningIntoChoice) {
          writeSafeReasoning(reasoningOverlap.flush());
        }
        for (const [idx, r] of toolArgOverlaps) {
          if (!flushedToolIdxs.has(idx)) {
            writeSafeToolArgs(idx, r.flush());
          }
        }
        if (!flushedContentIntoChoice) {
          writeSafeContent(overlap.flush());
        }
      }
      if (hasEmitData) {
        writeRaw(JSON.stringify(parsed));
      }
    } catch {
      const redactedRaw = redactDeep(raw);
      extraSseRedacted += redactedRaw.count;
      writeRaw(redactedRaw.value);
    }
  };

  const upstream = res.body as unknown as AsyncIterable<Buffer>;
  let settled = false;
  const settleAndPublish = async (statusCode: number): Promise<void> => {
    if (settled) return;
    settled = true;
    args.upstreamMsRef.value += performance.now() - args.upstreamStartMs;
    const totalLatencyMs = performance.now() - args.reqStart;
    const gatewayOverheadMs = Math.max(0, totalLatencyMs - args.upstreamMsRef.value);
    const promptTokens =
      capturedUsage?.prompt_tokens ?? Math.ceil(JSON.stringify(args.messages).length / 3);
    const completionTokens =
      capturedUsage?.completion_tokens ?? Math.ceil(contentChars / 4);
    const actualMicro = calcCostMicroInr(
      promptTokens,
      completionTokens,
      args.inputMicroInrPer1m,
      args.outputMicroInrPer1m,
    );
    if (args.ledger) {
      await args.ledger.settle(
        args.requestId,
        actualMicro,
        args.teamId,
        false,
        BigInt(promptTokens + completionTokens),
      );
    }
    args.tracePublisher?.publish({
      event_id: crypto.randomUUID(),
      trace_id: args.traceId,
      ...(args.parentTraceId ? { parent_trace_id: args.parentTraceId } : {}),
      request_id: args.requestId,
      team_id: args.teamId,
      route_policy: args.routePolicy,
      requested_model: args.requestedModel,
      resolved_model: args.resolvedModel,
      provider,
      status_code: statusCode,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      cost_micro_inr: Number(actualMicro),
      total_latency_ms: totalLatencyMs,
      gateway_overhead_ms: gatewayOverheadMs,
      cache_hit: false,
      fallback_chain: fallbackChain.map((e) => e.provider),
      chaos_injected: fallbackChain.some((e) => e.chaos === true),
      pii_redacted_count: args.inboundPiiCount + getSseRedactedCount(),
      ...(args.promptVersion ? { prompt_version: args.promptVersion } : {}),
      is_shadow: false,
      ...(statusCode >= 400 ? { error_code: statusCode === 499 ? 'client_aborted' : 'stream_failed' } : {}),
      created_at: new Date().toISOString(),
    });
  };

  try {
    await Promise.race([
      (async () => {
        for await (const chunk of upstream) {
          if (abortController.signal.aborted) break;
          parser.feed(chunk);
          for (const event of parser.parseEvents()) {
            if (event.usage) {
              capturedUsage = event.usage as { prompt_tokens?: number; completion_tokens?: number };
            }
            processEventData(event.data);
          }
        }
      })(),
      clientClosed.then(() => {
        clientAbortedRef.value = true;
        abortController.abort();
      }),
    ]);
  } catch {
    // Upstream error or abort; finalize stream below.
  } finally {
    try {
      reply.raw.removeListener('close', onClientClose);
    } catch {
      // ignore
    }
    abortController.abort();
    for (const event of parser.flush()) {
      processEventData(event.data);
    }
    if (args.piiEnabled) {
      flushAllOverlaps();
    }
    if (!reply.raw.writableEnded) {
      try {
        reply.raw.end();
      } catch {
        // socket destroyed by client
      }
    }
    const finalStatus = clientAbortedRef.value ? 499 : doneSent ? 200 : 502;
    await settleAndPublish(finalStatus);
    return { statusCode: finalStatus };
  }
}
