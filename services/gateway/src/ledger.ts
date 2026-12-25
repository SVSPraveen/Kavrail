import { calcCostMicroInr } from '@tomato/contracts';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export interface ReserveParams {
  requestId: string;
  kid: string;
  teamId: string;
  worstCaseMicro: bigint;
  rpmLimit?: number; // 0/undefined = unlimited
  budgetMicroInr?: number; // 0/undefined = unlimited
}

export type ReserveResult =
  | { ok: true; reservedMicro: bigint }
  | {
      ok: false;
      reason: 'rate_limit_exceeded' | 'budget_exceeded';
      retryAfterSec: number;
    };

export interface Ledger {
  reserve(params: ReserveParams): Promise<ReserveResult>;
  settle(
    requestId: string,
    actualMicro: bigint,
    teamId: string,
    isShadow: boolean,
  ): Promise<number>;
}

/** Worst-case reservation cost in micro_inr (ceil so sub-paisa never drops to 0). */
export function estimateWorstCaseMicro(
  messages: unknown[],
  maxTokens: number | undefined,
  inputPer1m: number,
  outputPer1m: number,
): bigint {
  if (!Array.isArray(messages)) throw new RangeError('messages must be an array');
  const promptTokens = Math.ceil(JSON.stringify(messages).length / 3);
  const completionTokens = Math.max(1, Math.ceil(Number(maxTokens ?? 1024)));
  return calcCostMicroInr(promptTokens, completionTokens, inputPer1m, outputPer1m);
}

/* -------------------------------------------------------------------------- */
/* InMemoryLedger (exact same semantics, injectable nowMs clock)              */
/* -------------------------------------------------------------------------- */

interface LeaseEntry {
  teamId: string;
  reservedMicro: bigint;
  expiryMs: number;
}

export class InMemoryLedger implements Ledger {
  private readonly nowMs: () => number;
  private readonly rpmWindows = new Map<string, number[]>();
  private readonly spend = new Map<string, bigint>();
  private readonly reserved = new Map<string, bigint>();
  private readonly leases = new Map<string, LeaseEntry>();
  private readonly settled = new Set<string>();

  constructor({ nowMs }: { nowMs?: () => number } = {}) {
    this.nowMs = nowMs ?? Date.now;
  }

  async reserve(params: ReserveParams): Promise<ReserveResult> {
    const {
      requestId,
      kid,
      teamId,
      worstCaseMicro,
      rpmLimit,
      budgetMicroInr,
    } = params;
    if (worstCaseMicro < 0n) throw new RangeError('worstCaseMicro must not be negative');
    const now = this.nowMs();

    // --- 60s sliding RPM window per key id --------------------------------
    if (rpmLimit && rpmLimit > 0) {
      const window = this.rpmWindows.get(kid) ?? [];
      const cutoff = now - 60_000;
      const valid = window.filter((t) => t > cutoff);
      if (valid.length >= rpmLimit) {
        const oldest = Math.min(...valid);
        const retryAfterSec = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));
        this.rpmWindows.set(kid, valid);
        return { ok: false, reason: 'rate_limit_exceeded', retryAfterSec };
      }
      valid.push(now);
      this.rpmWindows.set(kid, valid);
    }

    // --- Budget check: spend + reserved + worstCase <= budget -------------
    // Note: budgetMicroInr === 0 IS enforced (undefined = unlimited).
    if (budgetMicroInr !== undefined && budgetMicroInr >= 0) {
      const spend = this.spend.get(teamId) ?? 0n;
      const reserved = this.reserved.get(teamId) ?? 0n;
      if (spend + reserved + worstCaseMicro > BigInt(budgetMicroInr)) {
        return { ok: false, reason: 'budget_exceeded', retryAfterSec: 60 };
      }
    }

    // --- Reserve lease (TTL 300s) -----------------------------------------
    this.leases.set(requestId, {
      teamId,
      reservedMicro: worstCaseMicro,
      expiryMs: now + 300_000,
    });
    this.reserved.set(teamId, (this.reserved.get(teamId) ?? 0n) + worstCaseMicro);
    return { ok: true, reservedMicro: worstCaseMicro };
  }

  async settle(
    requestId: string,
    actualMicro: bigint,
    teamId: string,
    isShadow: boolean,
  ): Promise<number> {
    if (actualMicro < 0n) throw new RangeError('actualMicro must not be negative');
    // Strictly idempotent: never double-charge.
    if (this.settled.has(requestId)) return 0;
    this.settled.add(requestId);

    const lease = this.leases.get(requestId);
    this.leases.delete(requestId);
    const leasedMicro = (lease && lease.reservedMicro) ?? 0n;

    // Decrement reserved, clamped at >= 0.
    if (lease) {
      const current = this.reserved.get(teamId) ?? 0n;
      this.reserved.set(teamId, current > leasedMicro ? current - leasedMicro : 0n);
    }

    if (!isShadow) {
      this.spend.set(teamId, (this.spend.get(teamId) ?? 0n) + actualMicro);
    }
    return 1;
  }

  /** Free abandoned (TTL-expired) leases; returns count freed. */
  async sweepExpired(): Promise<number> {
    const now = this.nowMs();
    let freed = 0;
    for (const [requestId, lease] of this.leases) {
      if (lease.expiryMs <= now) {
        this.leases.delete(requestId);
        const current = this.reserved.get(lease.teamId) ?? 0n;
        this.reserved.set(
          lease.teamId,
          current > lease.reservedMicro ? current - lease.reservedMicro : 0n,
        );
        freed += 1;
      }
    }
    return freed;
  }
}

/* -------------------------------------------------------------------------- */
/* RedisLedger (atomic RPM + budget lease via Lua)                            */
/* -------------------------------------------------------------------------- */

export interface RedisLedgerLike {
  defineCommand(name: string, spec: { numberOfKeys: number; lua: string }): void;
  reserveLease?: (...args: string[]) => Promise<unknown>;
  settleLease?: (...args: string[]) => Promise<unknown>;
  sweepExpiredLeases?: (...args: string[]) => Promise<unknown>;
  set?: (key: string, value: string, nx: 'NX') => Promise<unknown>;
}

export class RedisLedger implements Ledger {
  private readonly redis: RedisLedgerLike;

  constructor(redis: RedisLedgerLike) {
    this.redis = redis;
    this.redis.defineCommand('reserveLease', {
      numberOfKeys: 2,
      lua: reserveLeaseLua,
    });
    this.redis.defineCommand('settleLease', {
      numberOfKeys: 2,
      lua: settleLeaseLua,
    });
    this.redis.defineCommand('sweepExpiredLeases', {
      numberOfKeys: 1,
      lua: sweepExpiredLeasesLua,
    });
  }

  /** Rehydrate team spend from Postgres on gateway startup without overwriting higher live spend. */
  async hydrateSpend(teamId: string, spentMicroInr: bigint | string): Promise<void> {
    if (typeof this.redis.set !== 'function') return;
    await this.redis.set(`kavrail:spend:${teamId}`, String(spentMicroInr), 'NX').catch(() => {});
  }

  /** Sweep abandoned leases past TTL from the expiry ZSET and refund kavrail:reserved:<teamId>. */
  async sweepExpired(nowEpochSec = Math.floor(Date.now() / 1000)): Promise<number> {
    if (typeof this.redis.sweepExpiredLeases !== 'function') return 0;
    const freed = await this.redis.sweepExpiredLeases('kavrail:leases:expiry', String(nowEpochSec));
    return Number(freed) || 0;
  }

  async reserve(params: ReserveParams): Promise<ReserveResult> {
    const {
      requestId,
      kid,
      teamId,
      worstCaseMicro,
      rpmLimit,
      budgetMicroInr,
    } = params;
    if (worstCaseMicro < 0n) throw new RangeError('worstCaseMicro must not be negative');
    if (typeof this.redis.reserveLease !== 'function') {
      throw new Error('Redis client did not register reserveLease command');
    }
    const rpmKey = `kavrail:rpm:${kid}`;
    const leaseKey = `kavrail:lease:${requestId}`;
    const raw = await this.redis.reserveLease(
      rpmKey,
      leaseKey,
      String(rpmLimit ?? 0),
      budgetMicroInr !== undefined && budgetMicroInr >= 0 ? String(budgetMicroInr) : '-1',
      teamId,
      String(worstCaseMicro),
      requestId,
      String(Math.floor(Date.now() / 1000) + 300),
    );
    const result = Array.isArray(raw) ? raw : [raw];
    const kind = String(result[0]);
    if (kind === 'ok') {
      return { ok: true, reservedMicro: BigInt(String(result[1] ?? 0)) };
    }
    return {
      ok: false,
      reason: kind === 'rate_limit_exceeded' ? 'rate_limit_exceeded' : 'budget_exceeded',
      retryAfterSec: Number(result[1] ?? 60),
    };
  }

  async settle(
    requestId: string,
    actualMicro: bigint,
    teamId: string,
    isShadow: boolean,
  ): Promise<number> {
    if (actualMicro < 0n) throw new RangeError('actualMicro must not be negative');
    if (typeof this.redis.settleLease !== 'function') {
      throw new Error('Redis client did not register settleLease command');
    }
    const leaseKey = `kavrail:lease:${requestId}`;
    const settledKey = `kavrail:settled:${requestId}`;
    const raw = await this.redis.settleLease(
      leaseKey,
      settledKey,
      teamId,
      String(actualMicro),
      isShadow ? '1' : '0',
      requestId,
    );
    return Number(raw) === 1 ? 1 : 0;
  }
}

const reserveLeaseLua = `
local rpmKey = KEYS[1]
local leaseKey = KEYS[2]
local rpmLimit = tonumber(ARGV[1])
local budgetMicro = tonumber(ARGV[2])
local teamId = ARGV[3]
local worstCaseMicro = tonumber(ARGV[4])

if not worstCaseMicro or worstCaseMicro < 0 then return {'error', 'invalid_worst_case'} end

-- Check budget BEFORE consuming RPM quota so budget-exhausted teams don't burn RPM.
-- budgetMicro < 0 means unlimited; budgetMicro == 0 strictly enforces zero spend.
local spendKey = 'kavrail:spend:' .. teamId
local reservedKey = 'kavrail:reserved:' .. teamId
local spend = tonumber(redis.call('GET', spendKey) or '0')
local reserved = tonumber(redis.call('GET', reservedKey) or '0')
if budgetMicro and budgetMicro >= 0 and (spend + reserved + worstCaseMicro) > budgetMicro then
  return {'budget_exceeded', 60}
end

-- 60s RPM window per key (INCR + EXPIRE 60 on first hit)
local count = redis.call('INCR', rpmKey)
if count == 1 then redis.call('EXPIRE', rpmKey, 60) end
if rpmLimit and rpmLimit > 0 and count > rpmLimit then
  local ttl = redis.call('TTL', rpmKey)
  return {'rate_limit_exceeded', ttl and ttl > 0 and ttl or 60}
end

-- Reserve lease with 300s TTL and register in ZSET expiry index so crashed requests never leak reserved budget.
local reqId = ARGV[5] or leaseKey
local expiryTs = tonumber(ARGV[6]) or 0
redis.call('SET', leaseKey, teamId .. ':' .. worstCaseMicro, 'EX', 300)
redis.call('INCRBY', reservedKey, worstCaseMicro)
if expiryTs > 0 then
  redis.call('ZADD', 'kavrail:leases:expiry', expiryTs, reqId .. ':' .. teamId .. ':' .. worstCaseMicro)
end
return {'ok', worstCaseMicro}
`;

const settleLeaseLua = `
local leaseKey = KEYS[1]
local settledKey = KEYS[2]
local teamId = ARGV[1]
local actualMicro = tonumber(ARGV[2])
local isShadow = ARGV[3] == '1'
local reqId = ARGV[4] or ''

-- Strictly idempotent: settled:<requestId> NX guard
local acquired = redis.call('SET', settledKey, '1', 'EX', 86400, 'NX')
if not acquired then return 0 end

-- Read + delete the lease
local leaseVal = redis.call('GET', leaseKey)
redis.call('DEL', leaseKey)
local leasedMicro = 0
if leaseVal then
  local microStr = string.match(leaseVal, ':(.+)$')
  leasedMicro = microStr and tonumber(microStr) or 0
end
if reqId ~= '' then
  redis.call('ZREM', 'kavrail:leases:expiry', reqId .. ':' .. teamId .. ':' .. leasedMicro)
end

-- Decrement reserved, clamped at >= 0
local reservedKey = 'kavrail:reserved:' .. teamId
local reserved = tonumber(redis.call('GET', reservedKey) or '0')
local newReserved = math.max(0, reserved - leasedMicro)
redis.call('SET', reservedKey, newReserved)

-- Apply actual spend (non-shadow only)
if not isShadow and actualMicro and actualMicro > 0 then
  local spendKey = 'kavrail:spend:' .. teamId
  redis.call('INCRBY', spendKey, actualMicro)
end
return 1
`;

const sweepExpiredLeasesLua = `
local expiryZset = KEYS[1]
local nowTs = tonumber(ARGV[1]) or 0
local expired = redis.call('ZRANGEBYSCORE', expiryZset, '-inf', nowTs, 'LIMIT', 0, 100)
local freed = 0
for _, member in ipairs(expired) do
  if redis.call('ZREM', expiryZset, member) == 1 then
    local reqId, teamId, microStr = string.match(member, '^([^:]+):([^:]+):(.+)$')
    if reqId and teamId and microStr then
      local settledKey = 'kavrail:settled:' .. reqId
      if redis.call('EXISTS', settledKey) == 0 then
        local leasedMicro = tonumber(microStr) or 0
        local reservedKey = 'kavrail:reserved:' .. teamId
        local reserved = tonumber(redis.call('GET', reservedKey) or '0')
        redis.call('SET', reservedKey, math.max(0, reserved - leasedMicro))
        redis.call('SET', settledKey, 'expired', 'EX', 86400, 'NX')
        freed = freed + 1
      end
    end
  end
end
return freed
`;
