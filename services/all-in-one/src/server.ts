import { readFileSync } from 'node:fs';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { buildGatewayApp } from '@tomato/gateway/app';
import { CircuitBreaker } from '@tomato/gateway/circuit-breaker';
import { RedisLedger } from '@tomato/gateway/ledger';
import { createPgPromptResolver, PgKeyStore } from '@tomato/gateway/pg-store';
import { Router } from '@tomato/gateway/router';
import { HttpEmbedder, PgSemanticCacheStore, resolveEmbeddingConfig, SemanticCacheService } from '@tomato/gateway/semantic-cache';
import { RedisTracePublisher } from '@tomato/gateway/trace-publisher';
import { buildControlPlaneApp } from '@tomato/control-plane/app';
import { PgControlPlaneStore } from '@tomato/control-plane/store';
import { TraceConsumer } from '@tomato/worker/trace-consumer';
import { EvalJobConsumer } from '@tomato/worker/eval-consumer';
import { createPgEvalRepo, PgTraceRepository } from '@tomato/worker/pg-repo';
import { createEdgeProxyServer, parseEnvBool, validateOptionalHttpUrl } from './proxy.js';

const PORT = Number(process.env.PORT) || 10000;
const HOST = '0.0.0.0';
const NODE_ENV = process.env.NODE_ENV ?? 'development';
const DATABASE_URL = process.env.DATABASE_URL ?? '';
const REDIS_URL = process.env.REDIS_URL ?? '';
const API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? '';
const CACHE_SIMILARITY_THRESHOLD = Number(process.env.CACHE_SIMILARITY_THRESHOLD) || 0.92;
const CACHE_TTL_SECONDS = Number(process.env.CACHE_TTL_SECONDS) || 300;
const ENABLE_CHAOS_HEADER =
  NODE_ENV === 'production'
    ? parseEnvBool(process.env.ENABLE_CHAOS_HEADER)
    : process.env.ENABLE_CHAOS_HEADER?.trim().toLowerCase() !== 'false';
const ENABLE_EVAL_HOOKS = parseEnvBool(process.env.ENABLE_EVAL_HOOKS);
const ALLOW_PROD_EVAL_HOOKS = parseEnvBool(process.env.ALLOW_PROD_EVAL_HOOKS);
const ALLOW_UNAUTH_EVAL_HOOKS = parseEnvBool(process.env.ALLOW_UNAUTH_EVAL_HOOKS);
const EVAL_SECRET = process.env.EVAL_SECRET || undefined;
const ADMIN_API_TOKEN = process.env.ADMIN_API_TOKEN || undefined;
const ALLOW_UNAUTH_ADMIN = parseEnvBool(process.env.ALLOW_UNAUTH_ADMIN);
const ALLOW_PROD_DEMO_BURST = parseEnvBool(process.env.ALLOW_PROD_DEMO_BURST);
const EVAL_API_KEY = process.env.EVAL_API_KEY ?? '';
const AUTO_MIGRATE = parseEnvBool(process.env.AUTO_MIGRATE);
const REFUND_AGENT_URL = validateOptionalHttpUrl(process.env.REFUND_AGENT_URL);
const INVALIDATE_CHANNEL = 'kavrail:config:invalidate';
const LIVE_EVENTS_CHANNEL = 'kavrail:live:events';

function validateStartupEnv(): void {
  if (NODE_ENV === 'production' && API_KEY_PEPPER.length < 16) {
    throw new Error('FATAL: API_KEY_PEPPER must be at least 16 characters in production');
  }
  if (!DATABASE_URL) {
    throw new Error('FATAL: DATABASE_URL is required (e.g. Neon Postgres with pgvector)');
  }
  if (!REDIS_URL) {
    throw new Error('FATAL: REDIS_URL is required (e.g. Redis Cloud 30 MB TCP Redis)');
  }
}

async function runMigration(pool: Pool): Promise<void> {
  const sql = readFileSync(new URL('../../../infra/migrations/001_init.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  console.log('migration 001_init.sql verified');
}

async function main(): Promise<void> {
  validateStartupEnv();

  // Single shared Postgres pool (max: 5) and 4 Redis connections total to stay
  // well inside Neon Free CU limits and Redis Cloud Free's 30-connection cap.
  const pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
  if (AUTO_MIGRATE) {
    await runMigration(pool);
  }

  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
  const sub = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
  const redisTraces = new Redis(REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
  const redisEvals = new Redis(REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
  await Promise.all([redisTraces.connect(), redisEvals.connect()]);

  const pgKeyStore = new PgKeyStore(pool);
  const promptResolver = createPgPromptResolver(pool);
  const redisLedger = new RedisLedger(redis);
  const tracePublisher = new RedisTracePublisher(redis);

  let semanticCache: SemanticCacheService | undefined;
  const embCfg = resolveEmbeddingConfig(process.env);
  if (embCfg) {
    semanticCache = new SemanticCacheService({
      store: new PgSemanticCacheStore(pool, embCfg.dim),
      embedder: new HttpEmbedder(embCfg.url, embCfg.apiKey, embCfg.model, embCfg.dim, embCfg.timeoutMs),
      embeddingModel: embCfg.model,
      embeddingDim: embCfg.dim,
      similarityThreshold: CACHE_SIMILARITY_THRESHOLD,
      ttlSeconds: CACHE_TTL_SECONDS,
    });
    console.log(`semantic cache enabled: host=${new URL(embCfg.url).host} model=${embCfg.model} dim=${embCfg.dim}`);
  }

  const hydrateFromPostgres = async (): Promise<void> => {
    try {
      const spendRows = await pool.query<{ team_id: string; spent_micro_inr: string; tokens_used: string }>(
        'SELECT team_id, spent_micro_inr::text, tokens_used::text FROM teams',
      );
      await Promise.all(
        spendRows.rows.flatMap((r) => [
          redisLedger.hydrateSpend(r.team_id, r.spent_micro_inr),
          redisLedger.hydrateTokens(r.team_id, r.tokens_used),
        ]),
      );
    } catch (err) {
      console.warn('budget hydration skipped:', err);
    }
  };
  await hydrateFromPostgres();
  redis.on('ready', () => {
    void hydrateFromPostgres();
  });

  const liveListeners = new Set<(payload: string) => void>();
  sub.on('message', (channel, payload) => {
    if (channel === INVALIDATE_CHANNEL) {
      try {
        const parsed = JSON.parse(payload) as { team_id?: string };
        pgKeyStore.invalidate(parsed.team_id);
        promptResolver.invalidate(parsed.team_id);
      } catch {
        pgKeyStore.invalidate('*');
        promptResolver.invalidate('*');
      }
      return;
    }
    if (channel === LIVE_EVENTS_CHANNEL) {
      for (const fn of liveListeners) {
        try {
          fn(payload);
        } catch {
          // Ignore individual SSE listener errors.
        }
      }
    }
  });
  await sub.subscribe(INVALIDATE_CHANNEL, LIVE_EVENTS_CHANNEL).catch((err: unknown) => {
    console.warn('pubsub subscribe failed; falling back to TTL poll:', err);
  });

  const sweepTimer = setInterval(() => {
    void redisLedger.sweepExpired().catch(() => {});
    void semanticCache?.pruneExpired().catch(() => {});
  }, 60_000);
  sweepTimer.unref();

  const gatewayApp = buildGatewayApp({
    keyStore: pgKeyStore,
    apiKeyPepper: API_KEY_PEPPER,
    router: new Router(),
    breaker: new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 }),
    enableChaosHeader: ENABLE_CHAOS_HEADER,
    ledger: redisLedger,
    tracePublisher,
    semanticCache,
    promptResolver: promptResolver.resolve,
  });
  const gatewayUrl = await gatewayApp.listen({ port: 0, host: '127.0.0.1' });

  const controlPlaneApp = buildControlPlaneApp({
    store: new PgControlPlaneStore(pool),
    apiKeyPepper: API_KEY_PEPPER,
    enableEvalHooks: ENABLE_EVAL_HOOKS,
    allowProdEvalHooks: ALLOW_PROD_EVAL_HOOKS,
    allowUnauthEvalHooks: ALLOW_UNAUTH_EVAL_HOOKS,
    evalSecret: EVAL_SECRET,
    adminToken: ADMIN_API_TOKEN,
    allowUnauthAdmin: ALLOW_UNAUTH_ADMIN,
    gatewayUrl,
    enableDemoBurst: NODE_ENV !== 'production' || ALLOW_PROD_DEMO_BURST,
    subscribeLiveEvents: async (onEvent) => {
      liveListeners.add(onEvent);
      return async () => {
        liveListeners.delete(onEvent);
      };
    },
    onConfigChanged: (teamId) => {
      void redis.publish(INVALIDATE_CHANNEL, JSON.stringify({ team_id: teamId, at: Date.now() })).catch(() => {});
    },
    onEvalJobQueued: (job) => {
      void redis.xadd('kavrail:eval-jobs', 'MAXLEN', '~', '5000', '*', 'payload', JSON.stringify(job)).catch(() => {});
    },
  });
  const controlPlaneUrl = await controlPlaneApp.listen({ port: 0, host: '127.0.0.1' });

  const traceConsumer = new TraceConsumer({
    stream: redisTraces,
    repo: new PgTraceRepository({ pool }),
  });
  const evalConsumer = new EvalJobConsumer({
    stream: redisEvals,
    repo: createPgEvalRepo(pool),
    gatewayUrl,
    apiKey: EVAL_API_KEY,
  });
  await Promise.all([traceConsumer.ensureGroup(), evalConsumer.ensureGroup()]);

  let running = true;
  const traceLoop = (async () => {
    while (running) {
      try {
        await traceConsumer.processBatch();
      } catch (err) {
        console.error('trace consumer batch error:', err);
      }
    }
  })();
  const evalLoop = (async () => {
    while (running) {
      try {
        await evalConsumer.processNext();
      } catch (err) {
        console.error('eval consumer error:', err);
      }
    }
  })();

  const edgeProxy = createEdgeProxyServer({
    gatewayUrl,
    controlPlaneUrl,
    refundAgentUrl: REFUND_AGENT_URL,
  });

  await new Promise<void>((resolve, reject) => {
    edgeProxy.once('error', reject);
    edgeProxy.listen(PORT, HOST, () => resolve());
  });
  console.log(`kavrail all-in-one listening on http://${HOST}:${PORT}`);

  const shutdown = () => {
    if (!running) return;
    running = false;
    clearInterval(sweepTimer);
    edgeProxy.close(() => {
      void Promise.allSettled([
        traceLoop,
        evalLoop,
        controlPlaneApp.close(),
        gatewayApp.close(),
      ])
        .then(() =>
          Promise.allSettled([sub.quit(), redis.quit(), redisTraces.quit(), redisEvals.quit(), pool.end()]),
        )
        .finally(() => process.exit(0));
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
