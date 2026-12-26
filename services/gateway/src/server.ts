import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { buildGatewayApp } from './app.js';
import { InMemoryKeyStore, type KeyStore } from './auth.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { InMemoryLedger, RedisLedger, type Ledger } from './ledger.js';
import { createPgPromptResolver, PgKeyStore } from './pg-store.js';
import { Router } from './router.js';
import { HttpEmbedder, PgSemanticCacheStore, resolveEmbeddingConfig, SemanticCacheService } from './semantic-cache.js';
import { InMemoryTracePublisher, RedisTracePublisher, type TracePublisher } from './trace-publisher.js';

const PORT = Number(process.env.PORT) || 8080;
const HOST = '0.0.0.0';
const API_KEY_PEPPER = process.env.API_KEY_PEPPER || '';
const DATABASE_URL = process.env.DATABASE_URL || '';
const REDIS_URL = process.env.REDIS_URL || '';
const CACHE_SIMILARITY_THRESHOLD = Number(process.env.CACHE_SIMILARITY_THRESHOLD) || 0.92;
const CACHE_TTL_SECONDS = Number(process.env.CACHE_TTL_SECONDS) || 300;
const ENABLE_CHAOS_HEADER =
  process.env.NODE_ENV === 'production'
    ? process.env.ENABLE_CHAOS_HEADER?.trim().toLowerCase() === 'true'
    : process.env.ENABLE_CHAOS_HEADER?.trim().toLowerCase() !== 'false';
const INVALIDATE_CHANNEL = 'kavrail:config:invalidate';

if (process.env.NODE_ENV === 'production') {
  if (API_KEY_PEPPER.length < 16) {
    console.error('FATAL: API_KEY_PEPPER must be at least 16 characters in production');
    process.exit(1);
  }
} else if (API_KEY_PEPPER.length < 16) {
  console.warn('WARNING: API_KEY_PEPPER is shorter than 16 characters; set a strong pepper for production');
}

async function main(): Promise<void> {
  let pool: Pool | null = null;
  let redis: Redis | null = null;
  let sub: Redis | null = null;
  let sweepTimer: ReturnType<typeof setInterval> | null = null;

  let keyStore: KeyStore = new InMemoryKeyStore();
  let ledger: Ledger = new InMemoryLedger();
  let tracePublisher: TracePublisher = new InMemoryTracePublisher();
  let semanticCache: SemanticCacheService | undefined;
  let promptResolver: ReturnType<typeof createPgPromptResolver> | undefined;

  if (DATABASE_URL) {
    pool = new Pool({ connectionString: DATABASE_URL, max: 10 });
    const pgKeyStore = new PgKeyStore(pool);
    keyStore = pgKeyStore;
    promptResolver = createPgPromptResolver(pool);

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

    if (REDIS_URL) {
      redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
      const redisLedger = new RedisLedger(redis);
      ledger = redisLedger;
      tracePublisher = new RedisTracePublisher(redis);

      const hydrateFromPostgres = async (): Promise<void> => {
        if (!pool) return;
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

      // Hydrate spend + tokens on boot AND on Redis reconnect.
      await hydrateFromPostgres();
      redis.on('ready', () => {
        void hydrateFromPostgres();
      });

      sweepTimer = setInterval(() => {
        void redisLedger.sweepExpired().catch(() => {});
        void semanticCache?.pruneExpired().catch(() => {});
      }, 60_000);
      sweepTimer.unref();

      sub = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
      sub.on('message', (channel, payload) => {
        if (channel !== INVALIDATE_CHANNEL) return;
        try {
          const parsed = JSON.parse(payload) as { team_id?: string };
          pgKeyStore.invalidate(parsed.team_id);
          promptResolver?.invalidate(parsed.team_id);
        } catch {
          pgKeyStore.invalidate('*');
          promptResolver?.invalidate('*');
        }
      });
      await sub.subscribe(INVALIDATE_CHANNEL).catch((err: unknown) => {
        console.warn('config invalidate subscribe failed; falling back to TTL poll:', err);
      });
    }
  } else if (REDIS_URL) {
    redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
    ledger = new RedisLedger(redis);
    tracePublisher = new RedisTracePublisher(redis);
  }

  const breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 15_000 });
  const router = new Router();

  const app = buildGatewayApp({
    keyStore,
    apiKeyPepper: API_KEY_PEPPER,
    router,
    breaker,
    enableChaosHeader: ENABLE_CHAOS_HEADER,
    ledger,
    tracePublisher,
    semanticCache,
    promptResolver: promptResolver?.resolve,
  });

  app.addHook('onClose', async () => {
    if (sweepTimer) clearInterval(sweepTimer);
    await sub?.quit().catch(() => {});
    await redis?.quit().catch(() => {});
    await pool?.end().catch(() => {});
  });

  const shutdown = () => {
    void app.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  const address = await app.listen({ port: PORT, host: HOST });
  console.log(`kavrail-gateway listening on ${address}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
