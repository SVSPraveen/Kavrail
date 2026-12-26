import { describe, it, expect } from 'vitest';
import { createPgPromptResolver, PgKeyStore } from '../src/pg-store.js';

describe('PgKeyStore', () => {
  it('caches key lookups, respects invalidation, and joins team limits', async () => {
    let queries = 0;
    let routePolicy: 'cheapest' | 'fastest' = 'cheapest';
    const fakePool = {
      async query() {
        queries += 1;
        return {
          rows: [{
            kid: 'k1',
            key_hmac: 'abc',
            team_id: 'team-1',
            revoked_at: null,
            is_active: true,
            key_rpm_limit: null,
            team_rpm: 120,
            budget_micro_inr: '50000000',
            route_policy: routePolicy,
            blocked_topics: ['crypto'],
            pii_mode: 'redact' as const,
            shadow_enabled: false,
            shadow_provider: null,
            shadow_sample_rate: 0,
          }],
        };
      },
    };
    let now = 1000;
    const store = new PgKeyStore(fakePool as never, 15_000, () => now);
    const first = await store.findByKid('k1');
    const second = await store.findByKid('k1');
    expect(queries).toBe(1);
    expect(first?.rpmLimit).toBe(120);
    expect(first?.budgetMicroInr).toBe(50_000_000);
    expect(second?.routePolicy).toBe('cheapest');

    routePolicy = 'fastest';
    store.invalidate('team-1');
    const third = await store.findByKid('k1');
    expect(queries).toBe(2);
    expect(third?.routePolicy).toBe('fastest');

    now += 20_000;
    await store.findByKid('k1');
    expect(queries).toBe(3);
  });

  it('rejects revoked or inactive keys', async () => {
    const fakePool = {
      async query() {
        return {
          rows: [{
            kid: 'rev1',
            key_hmac: 'abc',
            team_id: 't1',
            revoked_at: new Date(),
            is_active: false,
            key_rpm_limit: null,
            team_rpm: 10,
            budget_micro_inr: '100',
            route_policy: 'cheapest' as const,
            blocked_topics: [],
            pii_mode: 'redact' as const,
            shadow_enabled: false,
            shadow_provider: null,
            shadow_sample_rate: 0,
          }],
        };
      },
    };
    const store = new PgKeyStore(fakePool as never);
    expect(await store.findByKid('rev1')).toBeNull();
  });
});

describe('createPgPromptResolver', () => {
  it('renders live prompt version and picks up newly promoted version after invalidate', async () => {
    let liveVersion = 1;
    let template = 'V1 hello {{name}}';
    const fakePool = {
      async query() {
        return { rows: [{ version: liveVersion, template }] };
      },
    };
    const resolver = createPgPromptResolver(fakePool as never);
    expect(await resolver.resolve('refund', 't1', { name: 'Asha' })).toEqual({
      version: '1',
      rendered: 'V1 hello Asha',
    });
    liveVersion = 2;
    template = 'V2 hi {{name}}';
    resolver.invalidate('t1');
    expect(await resolver.resolve('refund', 't1', { name: 'Asha' })).toEqual({
      version: '2',
      rendered: 'V2 hi Asha',
    });
  });
});

describe('PgKeyStore security & token_budget mapping', () => {
  it('bounds cache size under random kid flood and skips DB for malformed kids', async () => {
    let queries = 0;
    const fakePool = {
      async query() {
        queries += 1;
        return { rows: [] };
      },
    };
    const store = new PgKeyStore(fakePool as never, 15_000, Date.now);
    expect(await store.findByKid('bad kid with spaces!')).toBeNull();
    expect(queries).toBe(0);

    for (let i = 0; i < 4500; i++) {
      await store.findByKid(`kid${i}`);
    }
    const cacheSize = (store as unknown as { cache: Map<string, unknown> }).cache.size;
    expect(cacheSize).toBeLessThanOrEqual(4096);
  });

  it('preserves token_budget null (unlimited) vs 0 (blocked)', async () => {
    const fakePool = {
      async query(_sql: string, params: string[]) {
        return {
          rows: [{
            kid: params[0],
            key_hmac: 'abc',
            team_id: 'team-1',
            revoked_at: null,
            is_active: true,
            key_rpm_limit: null,
            team_rpm: 10,
            budget_micro_inr: '0',
            token_budget: params[0] === 'kzero' ? '0' : null,
            route_policy: 'cheapest' as const,
            blocked_topics: [],
            pii_mode: 'redact' as const,
            shadow_enabled: false,
            shadow_provider: null,
            shadow_sample_rate: 0,
          }],
        };
      },
    };
    const store = new PgKeyStore(fakePool as never);
    expect((await store.findByKid('kzero'))?.tokenBudget).toBe(0);
    expect((await store.findByKid('knull'))?.tokenBudget).toBeNull();
  });
});
