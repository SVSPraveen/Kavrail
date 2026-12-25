/**
 * Circuit breaker with injectable clock for deterministic tests.
 *
 * States: 'closed' | 'open' | 'half_open'.
 * - closed: attempts allowed; failures count up; >= threshold -> open.
 * - open: attempts rejected; after cooldown -> half_open.
 * - half_open: single probe allowed; success -> closed, failure -> open immediately.
 *
 * L-010 invariant: chaos-injected skips MUST NOT call recordFailure().
 */

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerSnapshot {
  id: string;
  state: CircuitState;
  failures: number;
  failureThreshold: number;
  cooldownMs: number;
  openedAt: number | null;
}

interface BreakerState {
  state: CircuitState;
  failures: number;
  openedAt: number | null;
  halfOpenAttempts: number;
  halfOpenStartedAt: number | null;
}

export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly states = new Map<string, BreakerState>();

  constructor({
    failureThreshold = 3,
    cooldownMs = 15_000,
    now = Date.now,
  }: {
    failureThreshold?: number;
    cooldownMs?: number;
    now?: () => number;
  } = {}) {
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
    this.now = now;
  }

  /** Read-only availability check (never mutates half_open probe state). */
  isAvailable(id: string): boolean {
    const state = this.states.get(id);
    if (!state || state.state === 'closed') return true;
    if (state.state === 'open') {
      return state.openedAt !== null && this.now() - state.openedAt >= this.cooldownMs;
    }
    if (
      state.halfOpenAttempts > 0 &&
      state.halfOpenStartedAt !== null &&
      this.now() - state.halfOpenStartedAt >= this.cooldownMs
    ) {
      return true;
    }
    return state.halfOpenAttempts === 0;
  }

  /** Returns true if a request may attempt provider `id` right now. */
  canAttempt(id: string): boolean {
    const state = this.states.get(id);
    if (!state) return true;

    if (state.state === 'closed') return true;

    if (state.state === 'open') {
      if (
        state.openedAt !== null &&
        this.now() - state.openedAt >= this.cooldownMs
      ) {
        state.state = 'half_open';
        state.halfOpenAttempts = 0;
        state.halfOpenStartedAt = null;
        // Fall through to the half_open probe logic so the single probe is stamped.
      } else {
        return false;
      }
    }

    // half_open: strictly ONE probe. Auto-release if a probe hung/aborted past cooldown.
    if (state.state === 'half_open') {
      if (
        state.halfOpenAttempts > 0 &&
        state.halfOpenStartedAt !== null &&
        this.now() - state.halfOpenStartedAt >= this.cooldownMs
      ) {
        state.halfOpenAttempts = 0;
      }
      if (state.halfOpenAttempts > 0) return false;
      state.halfOpenAttempts = 1;
      state.halfOpenStartedAt = this.now();
      return true;
    }

    // closed.
    return true;
  }

  /** Record a successful upstream call for provider `id`. */
  recordSuccess(id: string): void {
    const state = this.states.get(id);
    if (!state) return;
    if (state.state === 'half_open') {
      state.state = 'closed';
      state.failures = 0;
      state.halfOpenAttempts = 0;
      state.halfOpenStartedAt = null;
      state.openedAt = null;
    } else {
      state.failures = 0;
    }
  }

  /** Release an in-flight half_open probe without counting a failure (e.g. client abort). */
  releaseProbe(id: string): void {
    const state = this.states.get(id);
    if (state && state.state === 'half_open') {
      state.halfOpenAttempts = 0;
      state.halfOpenStartedAt = null;
    }
  }

  /** Record a failed upstream call for provider `id`. */
  recordFailure(id: string): void {
    const state = this.states.get(id);
    if (!state) {
      const fresh: BreakerState = {
        state: 'closed',
        failures: 1,
        openedAt: null,
        halfOpenAttempts: 0,
        halfOpenStartedAt: null,
      };
      // First failure can open immediately when threshold is 1.
      if (fresh.failures >= this.failureThreshold) {
        fresh.state = 'open';
        fresh.openedAt = this.now();
      }
      this.states.set(id, fresh);
      return;
    }
    if (state.state === 'half_open') {
      // Probe failure re-opens immediately.
      state.state = 'open';
      state.openedAt = this.now();
      state.halfOpenAttempts = 0;
      state.halfOpenStartedAt = null;
      return;
    }
    state.failures += 1;
    if (state.failures >= this.failureThreshold) {
      state.state = 'open';
      state.openedAt = this.now();
    }
  }

  getSnapshot(): CircuitBreakerSnapshot[] {
    const result: CircuitBreakerSnapshot[] = [];
    for (const [id, state] of this.states) {
      result.push({
        id,
        state: state.state,
        failures: state.failures,
        failureThreshold: this.failureThreshold,
        cooldownMs: this.cooldownMs,
        openedAt: state.openedAt,
      });
    }
    return result;
  }

  getSnapshotFor(providerIds: string[]): CircuitBreakerSnapshot[] {
    const seen = new Set<string>();
    const result: CircuitBreakerSnapshot[] = [];
    const pushId = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const state = this.states.get(id);
      result.push({
        id,
        state: state?.state ?? 'closed',
        failures: state?.failures ?? 0,
        failureThreshold: this.failureThreshold,
        cooldownMs: this.cooldownMs,
        openedAt: state?.openedAt ?? null,
      });
    };
    for (const id of providerIds) pushId(id);
    for (const id of this.states.keys()) pushId(id);
    return result;
  }
}