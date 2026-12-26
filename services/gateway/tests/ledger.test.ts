import { describe, it, expect } from 'vitest';
import { InMemoryLedger, type ReserveParams } from '../src/ledger.js';

const baseParams: ReserveParams = {
  requestId: 'req-1',
  kid: 'kid-1',
  teamId: 'team-1',
  worstCaseMicro: 1n,
  rpmLimit: undefined,
  budgetMicroInr: undefined,
};

function paramsOver(overrides: Partial<ReserveParams>): ReserveParams {
  return { ...baseParams, ...overrides };
}

describe('InMemoryLedger', () => {
  it('allows unlimited reserves when no rpmLimit/budgetMicroInr set', async () => {
    const ledger = new InMemoryLedger();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        ledger.reserve(paramsOver({ requestId: `req-${i}` })),
      ),
    );
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it('RPM limit triggers rate_limit_exceeded with retryAfterSec', async () => {
    const ledger = new InMemoryLedger();
    for (let i = 0; i < 3; i++) {
      const r = await ledger.reserve(paramsOver({ requestId: `rpm-${i}`, rpmLimit: 3 }));
      expect(r.ok).toBe(true);
    }
    const r = await ledger.reserve(paramsOver({ requestId: 'rpm-4th', rpmLimit: 3 }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('rate_limit_exceeded');
      expect(r.retryAfterSec).toBeGreaterThanOrEqual(1);
    }
  });

  it('budget cap triggers budget_exceeded', async () => {
    const ledger = new InMemoryLedger();
    const r1 = await ledger.reserve(
      paramsOver({ requestId: 'b-1', worstCaseMicro: 6n, budgetMicroInr: 10 }),
    );
    expect(r1.ok).toBe(true);
    const r2 = await ledger.reserve(
      paramsOver({ requestId: 'b-2', worstCaseMicro: 6n, budgetMicroInr: 10 }),
    );
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.reason).toBe('budget_exceeded');
      expect(r2.retryAfterSec).toBe(60);
    }
  });

  it('concurrency burst: tight budget allowing only 5 -> exactly 5 succeed, 15 rejected', async () => {
    const ledger = new InMemoryLedger();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        ledger.reserve(
          paramsOver({ requestId: `burst-${i}`, worstCaseMicro: 1n, budgetMicroInr: 5 }),
        ),
      ),
    );
    const ok = results.filter((r) => r.ok);
    const rejected = results.filter((r) => !r.ok);
    expect(ok.length).toBe(5);
    expect(rejected.length).toBe(15);
    expect(rejected.every((r) => !r.ok && r.reason === 'budget_exceeded')).toBe(true);
  });

  it('idempotent settle: settling twice charges once and frees the lease once', async () => {
    const ledger = new InMemoryLedger();
    const r = await ledger.reserve(
      paramsOver({ requestId: 's-1', worstCaseMicro: 10n, budgetMicroInr: 100 }),
    );
    expect(r.ok).toBe(true);

    const s1 = await ledger.settle('s-1', 4n, 'team-1', false);
    expect(s1).toBe(1);
    const s2 = await ledger.settle('s-1', 4n, 'team-1', false);
    expect(s2).toBe(0); // already settled, never double-charge

    // Lease freed -> reserved capacity returns, allowing a new reserve under same budget.
    const r2 = await ledger.reserve(
      paramsOver({ requestId: 's-2', worstCaseMicro: 10n, budgetMicroInr: 100 }),
    );
    expect(r2.ok).toBe(true);
  });

  it('sweepExpired frees abandoned leases and returns count freed', async () => {
    let now = 1_000_000_000_000;
    const ledger = new InMemoryLedger({ nowMs: () => now });
    await ledger.reserve(paramsOver({ requestId: 'e-1', worstCaseMicro: 5n, budgetMicroInr: 100 }));
    await ledger.reserve(paramsOver({ requestId: 'e-2', worstCaseMicro: 5n, budgetMicroInr: 100 }));

    // Advance clock past the 300s lease TTL.
    now += 300_001;
    const freed = await ledger.sweepExpired();
    expect(freed).toBe(2);

    // Reserved capacity released -> budget available again.
    const r = await ledger.reserve(paramsOver({ requestId: 'e-3', worstCaseMicro: 20n, budgetMicroInr: 100 }));
    expect(r.ok).toBe(true);
  });

  it('strictly blocks budgetMicroInr === 0 even for free $0 models', async () => {
    const ledger = new InMemoryLedger();
    const r = await ledger.reserve(paramsOver({ requestId: 'z-1', worstCaseMicro: 0n, budgetMicroInr: 0 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('budget_exceeded');
  });

  it('enforces per-team tokenBudget (0 blocks, null unlimited, concurrency exact, settle delta & duplicate-safe)', async () => {
    const ledger = new InMemoryLedger();
    const zero = await ledger.reserve(paramsOver({ requestId: 't0', worstCaseMicro: 0n, worstCaseTokens: 10n, tokenBudget: 0 }));
    expect(zero.ok).toBe(false);
    if (!zero.ok) expect(zero.reason).toBe('token_budget_exceeded');

    const unlim = await ledger.reserve(paramsOver({ requestId: 'tu', worstCaseMicro: 0n, worstCaseTokens: 999999n, tokenBudget: null }));
    expect(unlim.ok).toBe(true);

    const burstLedger = new InMemoryLedger();
    const burst = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        burstLedger.reserve(paramsOver({ requestId: `tb-${i}`, worstCaseMicro: 0n, worstCaseTokens: 100n, tokenBudget: 350 })),
      ),
    );
    expect(burst.filter((x) => x.ok).length).toBe(3);
    expect(burst.filter((x) => !x.ok).every((x) => !x.ok && x.reason === 'token_budget_exceeded')).toBe(true);

    // Settle actualTokens < worstCase frees unused reserved tokens.
    expect(await burstLedger.settle('tb-0', 0n, 'team-1', false, 20n)).toBe(1);
    expect(await burstLedger.settle('tb-0', 0n, 'team-1', false, 999n)).toBe(0);
    const afterSettle = await burstLedger.reserve(paramsOver({ requestId: 'tb-after', worstCaseMicro: 0n, worstCaseTokens: 100n, tokenBudget: 350 }));
    expect(afterSettle.ok).toBe(true);
  });

  it('late settle after sweepExpired still charges actual spend and tokens without double-refunding', async () => {
    let now = 1_000_000_000_000;
    const ledger = new InMemoryLedger({ nowMs: () => now });
    await ledger.reserve(paramsOver({ requestId: 'sw-1', worstCaseMicro: 50n, worstCaseTokens: 50n, budgetMicroInr: 100, tokenBudget: 100 }));
    now += 300_001;
    expect(await ledger.sweepExpired()).toBe(1);
    expect(await ledger.settle('sw-1', 80n, 'team-1', false, 80n)).toBe(1);
    expect(await ledger.settle('sw-1', 80n, 'team-1', false, 80n)).toBe(0);
    const blocked = await ledger.reserve(paramsOver({ requestId: 'sw-2', worstCaseMicro: 30n, budgetMicroInr: 100 }));
    expect(blocked.ok).toBe(false);
    const tokBlocked = await ledger.reserve(paramsOver({ requestId: 'sw-3', worstCaseMicro: 0n, worstCaseTokens: 30n, tokenBudget: 100 }));
    expect(tokBlocked.ok).toBe(false);
  });
});
