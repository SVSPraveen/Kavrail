import { calcCostMicroInr } from '@tomato/contracts';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export interface ReserveParams {
  requestId: string;
  kid: string;
  teamId: string;
  worstCaseMicro: bigint;
  /** Worst-case prompt + completion tokens (including repair retry headroom). */
  worstCaseTokens?: bigint;
  /** Max requests per 60s window (0/undefined = unlimited). */
  rpmLimit?: number;
  /** Team INR budget cap in micro_inr (0 = strictly blocked, undefined = unlimited). */
  budgetMicroInr?: number;
  /** Team token budget cap (0 = strictly blocked, null/undefined = unlimited). */
  tokenBudget?: number | null;
}

export type ReserveResult =
  | { ok: true; reservedMicro: bigint; reservedTokens: bigint }
  | {
      ok: false;
      reason: 'rate_limit_exceeded' | 'budget_exceeded' | 'token_budget_exceeded';
      retryAfterSec: number;
    };

export interface Ledger {
  reserve(params: ReserveParams): Promise<ReserveResult>;
  settle(
    requestId: string,
    actualMicro: bigint,
    teamId: string,
    isShadow: boolean,
    actualTokens?: bigint,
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

/** Worst-case reservation tokens (prompt estimate + max_tokens cap). */
export function estimateWorstCaseTokens(
  messages: unknown[],
  maxTokens: number | undefined,
): bigint {
  if (!Array.isArray(messages)) throw new RangeError('messages must be an array');
  const promptTokens = Math.ceil(JSON.stringify(messages).length / 3);
  const completionTokens = Math.max(1, Math.ceil(Number(maxTokens ?? 1024)));
  return BigInt(promptTokens + completionTokens);
}

/* -------------------------------------------------------------------------- */
/* InMemoryLedger (exact same semantics, injectable nowMs clock)              */
/* -------------------------------------------------------------------------- */

interface LeaseEntry {
  teamId: string;
  reservedMicro: bigint;
  reservedTokens: bigint;
  expiryMs: number;
}

export class InMemoryLedger implements Ledger {
  private readonly nowMs: () => number;
  private readonly rpmWindows = new Map<string, number[]>();
  private readonly spend = new Map<string, bigint>();
  private readonly reserved = new Map<string, bigint>();
  private readonly tokensUsed = new Map<string, bigint>();
  private readonly tokensReserved = new Map<string, bigint>();
  private readonly leases = new Map<string, LeaseEntry>();
  private readonly settledState = new Map<string, '1' | 'expired'>();

  constructor({ nowMs }: { nowMs?: () => number } = {}) {
    this.nowMs = nowMs ?? Date.now;
  }

  async reserve(params: ReserveParams): Promise<ReserveResult> {
    const {
      requestId,
      kid,
      teamId,
      worstCaseMicro,
      worstCaseTokens = 0n,
      rpmLimit,
      budgetMicroInr,
      tokenBudget,
    } = params;
    if (worstCaseMicro < 0n) throw new RangeError('worstCaseMicro must not be negative');
    if (worstCaseTokens < 0n) throw new RangeError('worstCaseTokens must not be negative');
    const now = this.nowMs();

    // Check monetary budget BEFORE consuming RPM quota (0 strictly blocks even free $0 models).
    if (budgetMicroInr !== undefined && budgetMicroInr >= 0) {
      if (budgetMicroInr === 0) {
        return { ok: false, reason: 'budget_exceeded', retryAfterSec: 60 };
      }
      const spend = this.spend.get(teamId) ?? 0n;
      const reserved = this.reserved.get(teamId) ?? 0n;
      if (spend + reserved + worstCaseMicro > BigInt(budgetMicroInr)) {
        return { ok: false, reason: 'budget_exceeded', retryAfterSec: 60 };
      }
    }

    // Check token budget BEFORE consuming RPM quota (0 strictly blocks; null/undefined = unlimited).
    if (tokenBudget !== undefined && tokenBudget !== null && tokenBudget >= 0) {
      if (tokenBudget === 0) {
        return { ok: false, reason: 'token_budget_exceeded', retryAfterSec: 60 };
      }
      const used = this.tokensUsed.get(teamId) ?? 0n;
      const resTok = this.tokensReserved.get(teamId) ?? 0n;
      if (used + resTok + worstCaseTokens > BigInt(tokenBudget)) {
        return { ok: false, reason: 'token_budget_exceeded', retryAfterSec: 60 };
      }
    }

    // 60s sliding RPM window per key id.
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

    if (this.leases.has(requestId)) {
      return { ok: true, reservedMicro: worstCaseMicro, reservedTokens: worstCaseTokens };
    }
    this.leases.set(requestId, {
      teamId,
      reservedMicro: worstCaseMicro,
      reservedTokens: worstCaseTokens,
      expiryMs: now + 300_000,
    });
    this.reserved.set(teamId, (this.reserved.get(teamId) ?? 0n) + worstCaseMicro);
    this.tokensReserved.set(teamId, (this.tokensReserved.get(teamId) ?? 0n) + worstCaseTokens);
    return { ok: true, reservedMicro: worstCaseMicro, reservedTokens: worstCaseTokens };
  }

  async settle(
    requestId: string,
    actualMicro: bigint,
    teamId: string,
    isShadow: boolean,
    actualTokens = 0n,
  ): Promise<number> {
    if (actualMicro < 0n) throw new RangeError('actualMicro must not be negative');
    if (actualTokens < 0n) throw new RangeError('actualTokens must not be negative');
    const prior = this.settledState.get(requestId);
    if (prior === '1') return 0;

    this.settledState.set(requestId, '1');
    // Only release reserved balances if sweepExpired did NOT already release them.
    if (prior !== 'expired') {
      const lease = this.leases.get(requestId);
      this.leases.delete(requestId);
      if (lease) {
        const owner = lease.teamId;
        const curMicro = this.reserved.get(owner) ?? 0n;
        this.reserved.set(owner, curMicro > lease.reservedMicro ? curMicro - lease.reservedMicro : 0n);
        const curTok = this.tokensReserved.get(owner) ?? 0n;
        this.tokensReserved.set(owner, curTok > lease.reservedTokens ? curTok - lease.reservedTokens : 0n);
      }
    }

    if (!isShadow) {
      this.spend.set(teamId, (this.spend.get(teamId) ?? 0n) + actualMicro);
      this.tokensUsed.set(teamId, (this.tokensUsed.get(teamId) ?? 0n) + actualTokens);
    }
    return 1;
  }

  /** Free abandoned (TTL-expired) leases; marks 'expired' so late settle still bills actual usage. */
  async sweepExpired(): Promise<number> {
    const now = this.nowMs();
    let freed = 0;
    for (const [requestId, lease] of this.leases) {
      if (lease.expiryMs <= now) {
        this.leases.delete(requestId);
        const curMicro = this.reserved.get(lease.teamId) ?? 0n;
        this.reserved.set(
          lease.teamId,
          curMicro > lease.reservedMicro ? curMicro - lease.reservedMicro : 0n,
        );
        const curTok = this.tokensReserved.get(lease.teamId) ?? 0n;
        this.tokensReserved.set(
          lease.teamId,
          curTok > lease.reservedTokens ? curTok - lease.reservedTokens : 0n,
        );
        if (this.settledState.get(requestId) !== '1') {
          this.settledState.set(requestId, 'expired');
        }
        freed += 1;
      }
    }
    return freed;
  }
}

/* -------------------------------------------------------------------------- */
/* RedisLedger (atomic RPM + INR & token budget lease via Lua)                */
/* -------------------------------------------------------------------------- */

export interface RedisLedgerLike {
  defineCommand(name: string, spec: { numberOfKeys: number; lua: string }): void;
  reserveLease?: (...args: string[]) => Promise<unknown>;
  settleLease?: (...args: string[]) => Promise<unknown>;
  sweepExpiredLeases?: (...args: string[]) => Promise<unknown>;
  hydrateMax?: (...args: string[]) => Promise<unknown>;
  set?: (key: string, value: string, nx: 'NX') => Promise<unknown>;
}

function safePipePart(value: string): string {
  return value.replace(/\|/g, '_');
}

export class RedisLedger implements Ledger {
  private readonly redis: RedisLedgerLike;

  constructor(redis: RedisLedgerLike) {
    this.redis = redis;
    this.redis.defineCommand('reserveLease', { numberOfKeys: 2, lua: reserveLeaseLua });
    this.redis.defineCommand('settleLease', { numberOfKeys: 2, lua: settleLeaseLua });
    this.redis.defineCommand('sweepExpiredLeases', { numberOfKeys: 1, lua: sweepExpiredLeasesLua });
    this.redis.defineCommand('hydrateMax', { numberOfKeys: 1, lua: hydrateMaxLua });
  }

  /** Rehydrate team spend from Postgres using atomic MAX so post-restart traffic never pins lower spend. */
  async hydrateSpend(teamId: string, spentMicroInr: bigint | string): Promise<void> {
    if (typeof this.redis.hydrateMax === 'function') {
      await this.redis.hydrateMax(`kavrail:spend:${teamId}`, String(spentMicroInr)).catch(() => {});
      return;
    }
    if (typeof this.redis.set === 'function') {
      await this.redis.set(`kavrail:spend:${teamId}`, String(spentMicroInr), 'NX').catch(() => {});
    }
  }

  /** Rehydrate team tokens_used from Postgres using atomic MAX. */
  async hydrateTokens(teamId: string, tokensUsed: bigint | string): Promise<void> {
    if (typeof this.redis.hydrateMax === 'function') {
      await this.redis.hydrateMax(`kavrail:tokens_used:${teamId}`, String(tokensUsed)).catch(() => {});
      return;
    }
    if (typeof this.redis.set === 'function') {
      await this.redis.set(`kavrail:tokens_used:${teamId}`, String(tokensUsed), 'NX').catch(() => {});
    }
  }

  /** Sweep abandoned leases past TTL from the expiry ZSET and refund reserved balances. */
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
      worstCaseTokens = 0n,
      rpmLimit,
      budgetMicroInr,
      tokenBudget,
    } = params;
    if (worstCaseMicro < 0n) throw new RangeError('worstCaseMicro must not be negative');
    if (worstCaseTokens < 0n) throw new RangeError('worstCaseTokens must not be negative');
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
      safePipePart(teamId),
      String(worstCaseMicro),
      safePipePart(requestId),
      String(Math.floor(Date.now() / 1000) + 300),
      tokenBudget !== undefined && tokenBudget !== null && tokenBudget >= 0 ? String(tokenBudget) : '-1',
      String(worstCaseTokens),
    );
    const result = Array.isArray(raw) ? raw : [raw];
    const kind = String(result[0]);
    if (kind === 'ok') {
      return {
        ok: true,
        reservedMicro: BigInt(String(result[1] ?? 0)),
        reservedTokens: BigInt(String(result[2] ?? 0)),
      };
    }
    return {
      ok: false,
      reason:
        kind === 'rate_limit_exceeded'
          ? 'rate_limit_exceeded'
          : kind === 'token_budget_exceeded'
            ? 'token_budget_exceeded'
            : 'budget_exceeded',
      retryAfterSec: Number(result[1] ?? 60),
    };
  }

  async settle(
    requestId: string,
    actualMicro: bigint,
    teamId: string,
    isShadow: boolean,
    actualTokens = 0n,
  ): Promise<number> {
    if (actualMicro < 0n) throw new RangeError('actualMicro must not be negative');
    if (actualTokens < 0n) throw new RangeError('actualTokens must not be negative');
    if (typeof this.redis.settleLease !== 'function') {
      throw new Error('Redis client did not register settleLease command');
    }
    const leaseKey = `kavrail:lease:${requestId}`;
    const settledKey = `kavrail:settled:${requestId}`;
    const raw = await this.redis.settleLease(
      leaseKey,
      settledKey,
      safePipePart(teamId),
      String(actualMicro),
      isShadow ? '1' : '0',
      safePipePart(requestId),
      String(actualTokens),
    );
    return Number(raw) === 1 ? 1 : 0;
  }
}

const hydrateMaxLua = `
local key = KEYS[1]
local incoming = tonumber(ARGV[1]) or 0
local current = tonumber(redis.call('GET', key) or '0')
if incoming > current then
  redis.call('SET', key, incoming)
  return incoming
end
return current
`;

const reserveLeaseLua = `
local rpmKey = KEYS[1]
local leaseKey = KEYS[2]
local rpmLimit = tonumber(ARGV[1])
local budgetMicro = tonumber(ARGV[2])
local teamId = ARGV[3]
local worstCaseMicro = tonumber(ARGV[4])
local reqId = ARGV[5] or leaseKey
local expiryTs = tonumber(ARGV[6]) or 0
local tokenBudget = tonumber(ARGV[7]) or -1
local worstCaseTokens = tonumber(ARGV[8]) or 0

if not worstCaseMicro or worstCaseMicro < 0 then return {'error', 'invalid_worst_case'} end
if not worstCaseTokens or worstCaseTokens < 0 then return {'error', 'invalid_worst_tokens'} end

-- Check INR budget BEFORE consuming RPM quota (0 strictly blocks even free $0 models).
local spendKey = 'kavrail:spend:' .. teamId
local reservedKey = 'kavrail:reserved:' .. teamId
local spend = tonumber(redis.call('GET', spendKey) or '0')
local reserved = tonumber(redis.call('GET', reservedKey) or '0')
if budgetMicro and budgetMicro >= 0 then
  if budgetMicro == 0 or (spend + reserved + worstCaseMicro) > budgetMicro then
    return {'budget_exceeded', 60}
  end
end

-- Check token budget BEFORE consuming RPM quota (-1 = unlimited, 0 = strictly blocked).
local tokUsedKey = 'kavrail:tokens_used:' .. teamId
local tokReservedKey = 'kavrail:tokens_reserved:' .. teamId
local tokUsed = tonumber(redis.call('GET', tokUsedKey) or '0')
local tokReserved = tonumber(redis.call('GET', tokReservedKey) or '0')
if tokenBudget and tokenBudget >= 0 then
  if tokenBudget == 0 or (tokUsed + tokReserved + worstCaseTokens) > tokenBudget then
    return {'token_budget_exceeded', 60}
  end
end

-- 60s RPM window per key (INCR + EXPIRE 60 on first hit).
local count = redis.call('INCR', rpmKey)
if count == 1 then redis.call('EXPIRE', rpmKey, 60) end
if rpmLimit and rpmLimit > 0 and count > rpmLimit then
  local ttl = redis.call('TTL', rpmKey)
  return {'rate_limit_exceeded', ttl and ttl > 0 and ttl or 60}
end

-- Pipe-safe lease payload (teamId|micro|tokens) + ZSET expiry index.
local leaseVal = teamId .. '|' .. worstCaseMicro .. '|' .. worstCaseTokens
redis.call('SET', leaseKey, leaseVal, 'EX', 300)
redis.call('INCRBY', reservedKey, worstCaseMicro)
if worstCaseTokens > 0 then
  redis.call('INCRBY', tokReservedKey, worstCaseTokens)
end
if expiryTs > 0 then
  redis.call('ZADD', 'kavrail:leases:expiry', expiryTs, reqId .. '|' .. leaseVal)
end
return {'ok', worstCaseMicro, worstCaseTokens}
`;

const settleLeaseLua = `
local leaseKey = KEYS[1]
local settledKey = KEYS[2]
local teamId = ARGV[1]
local actualMicro = tonumber(ARGV[2]) or 0
local isShadow = ARGV[3] == '1'
local reqId = ARGV[4] or ''
local actualTokens = tonumber(ARGV[5]) or 0

-- Distinguish '1' (already billed once) from 'expired' (reservation swept, actual usage still unbilled).
local prior = redis.call('GET', settledKey)
if prior == '1' then return 0 end
redis.call('SET', settledKey, '1', 'EX', 86400)

if prior ~= 'expired' then
  local leaseVal = redis.call('GET', leaseKey)
  redis.call('DEL', leaseKey)
  local owner, microStr, tokStr = nil, '0', '0'
  if leaseVal then
    owner, microStr, tokStr = string.match(leaseVal, '^([^|]+)|([^|]+)|([^|]+)$')
  end
  local leasedMicro = tonumber(microStr) or 0
  local leasedTokens = tonumber(tokStr) or 0
  local targetTeam = owner or teamId
  if reqId ~= '' and leaseVal then
    redis.call('ZREM', 'kavrail:leases:expiry', reqId .. '|' .. leaseVal)
  end
  local reservedKey = 'kavrail:reserved:' .. targetTeam
  local reserved = tonumber(redis.call('GET', reservedKey) or '0')
  redis.call('SET', reservedKey, math.max(0, reserved - leasedMicro))
  local tokReservedKey = 'kavrail:tokens_reserved:' .. targetTeam
  local tokReserved = tonumber(redis.call('GET', tokReservedKey) or '0')
  redis.call('SET', tokReservedKey, math.max(0, tokReserved - leasedTokens))
end

if not isShadow then
  if actualMicro > 0 then
    redis.call('INCRBY', 'kavrail:spend:' .. teamId, actualMicro)
  end
  if actualTokens > 0 then
    redis.call('INCRBY', 'kavrail:tokens_used:' .. teamId, actualTokens)
  end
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
    local reqId, teamId, microStr, tokStr = string.match(member, '^([^|]+)|([^|]+)|([^|]+)|([^|]+)$')
    if reqId and teamId and microStr and tokStr then
      local settledKey = 'kavrail:settled:' .. reqId
      if redis.call('EXISTS', settledKey) == 0 then
        local leasedMicro = tonumber(microStr) or 0
        local leasedTokens = tonumber(tokStr) or 0
        local reservedKey = 'kavrail:reserved:' .. teamId
        local reserved = tonumber(redis.call('GET', reservedKey) or '0')
        redis.call('SET', reservedKey, math.max(0, reserved - leasedMicro))
        local tokReservedKey = 'kavrail:tokens_reserved:' .. teamId
        local tokReserved = tonumber(redis.call('GET', tokReservedKey) or '0')
        redis.call('SET', tokReservedKey, math.max(0, tokReserved - leasedTokens))
        redis.call('SET', settledKey, 'expired', 'EX', 86400, 'NX')
        freed = freed + 1
      end
    end
  end
end
return freed
`;
