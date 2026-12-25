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
});
