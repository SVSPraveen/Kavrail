import { Pool } from 'pg';
import { Redis } from 'ioredis';
import { buildControlPlaneApp } from './app.js';
import { PgControlPlaneStore } from './store.js';

const PORT = Number(process.env.PORT) || 8081;
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://tomato:tomato@postgres:5432/tomato';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://redis:6379';
const API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? '';
const isTrue = (v: string | undefined) => v?.trim().toLowerCase() === 'true';
const ENABLE_EVAL_HOOKS = isTrue(process.env.ENABLE_EVAL_HOOKS);
const ALLOW_PROD_EVAL_HOOKS = isTrue(process.env.ALLOW_PROD_EVAL_HOOKS);
const ALLOW_UNAUTH_EVAL_HOOKS = isTrue(process.env.ALLOW_UNAUTH_EVAL_HOOKS);
const EVAL_SECRET = process.env.EVAL_SECRET || undefined;
const ADMIN_API_TOKEN = process.env.ADMIN_API_TOKEN || undefined;
const ALLOW_UNAUTH_ADMIN = isTrue(process.env.ALLOW_UNAUTH_ADMIN);
const GATEWAY_URL = process.env.KAVRAIL_GATEWAY_URL || process.env.TOMATO_GATEWAY_URL || 'http://caddy:8000';
const ALLOW_PROD_DEMO_BURST = isTrue(process.env.ALLOW_PROD_DEMO_BURST);
const LIVE_EVENTS_CHANNEL = 'kavrail:live:events';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production' && API_KEY_PEPPER.length < 16) {
    console.error('Refusing startup: API_KEY_PEPPER must be >= 16 chars in production');
    process.exit(1);
  }
  const pool = new Pool({ connectionString: DATABASE_URL, max: 10 });
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
  const liveSub = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
  const liveListeners = new Set<(payload: string) => void>();
  liveSub.on('message', (channel, payload) => {
    if (channel !== LIVE_EVENTS_CHANNEL) return;
    for (const fn of liveListeners) {
      try { fn(payload); } catch { /* ignore listener errors */ }
    }
  });
  await liveSub.subscribe(LIVE_EVENTS_CHANNEL).catch((err: unknown) => {
    console.warn('live event subscribe failed:', err);
  });
  const store = new PgControlPlaneStore(pool);

  const app = buildControlPlaneApp({
    store,
    apiKeyPepper: API_KEY_PEPPER,
    enableEvalHooks: ENABLE_EVAL_HOOKS,
    allowProdEvalHooks: ALLOW_PROD_EVAL_HOOKS,
    allowUnauthEvalHooks: ALLOW_UNAUTH_EVAL_HOOKS,
    evalSecret: EVAL_SECRET,
    adminToken: ADMIN_API_TOKEN,
    allowUnauthAdmin: ALLOW_UNAUTH_ADMIN,
    gatewayUrl: GATEWAY_URL,
    enableDemoBurst: process.env.NODE_ENV !== 'production' || ALLOW_PROD_DEMO_BURST,
    subscribeLiveEvents: async (onEvent) => {
      liveListeners.add(onEvent);
      return async () => {
        liveListeners.delete(onEvent);
      };
    },
    onConfigChanged: (teamId) => {
      void redis.publish('kavrail:config:invalidate', JSON.stringify({ team_id: teamId, at: Date.now() })).catch(() => {});
    },
    onEvalJobQueued: (job) => {
      void redis.xadd('kavrail:eval-jobs', 'MAXLEN', '~', '5000', '*', 'payload', JSON.stringify(job)).catch(() => {});
    },
  });

  app.addHook('onClose', async () => {
    await liveSub.quit().catch(() => {});
    await redis.quit().catch(() => {});
    await pool.end().catch(() => {});
  });

  const addr = await app.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`kavrail-control-plane listening on ${addr}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
