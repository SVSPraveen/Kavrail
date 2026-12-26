import type { Pool } from 'pg';
import type { KeyStore, StoredApiKey } from './auth.js';

interface JoinedKeyRow {
  kid: string;
  key_hmac: string;
  team_id: string;
  revoked_at: Date | string | null;
  is_active: boolean;
  key_rpm_limit: number | null;
  team_rpm: number | string | null;
  budget_micro_inr: string | number | null;
  token_budget: string | number | null;
  route_policy: 'cheapest' | 'fastest' | 'best_quality';
  blocked_topics: string[] | null;
  pii_mode: 'redact' | 'off' | null;
  shadow_enabled: boolean | null;
  shadow_provider: string | null;
  shadow_sample_rate: number | string | null;
}

interface CacheEntry {
  key: StoredApiKey | null;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 4096;
const KID_FORMAT_RE = /^[A-Za-z0-9_-]{1,64}$/;

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, maxEntries = MAX_CACHE_ENTRIES): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Postgres-backed KeyStore joining api_keys + teams with a bounded TTL cache
 * invalidated immediately by Redis pub/sub (`kavrail:config:invalidate`).
 */
export class PgKeyStore implements KeyStore {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly ttlMs = 15_000,
    private readonly nowMs: () => number = Date.now,
  ) {}

  invalidate(teamId?: string): void {
    if (!teamId || teamId === '*') {
      this.cache.clear();
      return;
    }
    for (const [kid, entry] of this.cache) {
      if (!entry.key || entry.key.teamId === teamId) {
        this.cache.delete(kid);
      }
    }
  }

  async findByKid(kid: string): Promise<StoredApiKey | null> {
    if (!KID_FORMAT_RE.test(kid)) return null;
    const now = this.nowMs();
    const cached = this.cache.get(kid);
    if (cached && cached.expiresAt > now) {
      return cached.key ? { ...cached.key } : null;
    }

    const res = await this.pool.query<JoinedKeyRow>(
      `SELECT
         k.kid, k.key_hmac, k.team_id, k.revoked_at, k.is_active,
         k.rpm_limit AS key_rpm_limit,
         t.rpm AS team_rpm,
         t.budget_micro_inr::text AS budget_micro_inr,
         t.token_budget::text AS token_budget,
         t.route_policy,
         t.blocked_topics,
         t.pii_mode,
         t.shadow_enabled,
         t.shadow_provider,
         t.shadow_sample_rate::float AS shadow_sample_rate
       FROM api_keys k
       INNER JOIN teams t ON t.team_id = k.team_id
       WHERE k.kid = $1
       LIMIT 1`,
      [kid],
    );
    const row = res.rows[0];
    if (!row || !row.is_active || row.revoked_at !== null) {
      setBounded(this.cache, kid, { key: null, expiresAt: now + this.ttlMs });
      return null;
    }

    const keyRpm = row.key_rpm_limit !== null ? Number(row.key_rpm_limit) : null;
    const teamRpm = row.team_rpm !== null ? Number(row.team_rpm) : null;
    const rpmLimit =
      keyRpm && keyRpm > 0 && teamRpm && teamRpm > 0
        ? Math.min(keyRpm, teamRpm)
        : keyRpm && keyRpm > 0
          ? keyRpm
          : teamRpm && teamRpm > 0
            ? teamRpm
            : undefined;
    const budget = row.budget_micro_inr !== null ? Number(row.budget_micro_inr) : undefined;
    const tokenBudgetRaw =
      row.token_budget !== null && row.token_budget !== undefined ? Number(row.token_budget) : null;
    const tokenBudget =
      tokenBudgetRaw !== null && Number.isSafeInteger(tokenBudgetRaw) && tokenBudgetRaw >= 0
        ? tokenBudgetRaw
        : null;
    const stored: StoredApiKey = {
      kid: row.kid,
      keyHmac: row.key_hmac,
      teamId: row.team_id,
      revokedAt: null,
      routePolicy: row.route_policy,
      rpmLimit,
      budgetMicroInr: budget !== undefined && Number.isSafeInteger(budget) && budget >= 0 ? budget : undefined,
      tokenBudget,
      blockedTopics: Array.isArray(row.blocked_topics) ? row.blocked_topics : [],
      piiMode: row.pii_mode === 'off' ? 'off' : 'redact',
      shadowEnabled: Boolean(row.shadow_enabled),
      shadowProvider: row.shadow_provider ?? undefined,
      shadowSampleRate: row.shadow_sample_rate !== null ? Number(row.shadow_sample_rate) : 0,
    };
    setBounded(this.cache, kid, { key: stored, expiresAt: now + this.ttlMs });
    return { ...stored };
  }
}

interface PromptRow {
  version: number;
  template: string;
}

/**
 * Resolves the currently live prompt version for (team_id, prompt_name) with a
 * short TTL cache invalidated on `kavrail:config:invalidate` so promote needs
 * zero gateway deploys.
 */
export function createPgPromptResolver(
  pool: Pick<Pool, 'query'>,
  ttlMs = 15_000,
  nowMs: () => number = Date.now,
) {
  const cache = new Map<string, { value: PromptRow | null; expiresAt: number }>();

  const invalidate = (teamId?: string) => {
    if (!teamId || teamId === '*') {
      cache.clear();
      return;
    }
    for (const k of cache.keys()) {
      if (k.startsWith(`${teamId}::`)) cache.delete(k);
    }
  };

  const resolve = async (
    promptRef: string,
    teamId: string,
    vars: Record<string, string>,
  ): Promise<{ version: string; rendered: string } | null> => {
    const cacheKey = `${teamId}::${promptRef}`;
    const now = nowMs();
    let row: PromptRow | null;
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      row = cached.value;
    } else {
      const res = await pool.query<PromptRow>(
        `SELECT pv.version, pv.template
         FROM prompts p
         INNER JOIN prompt_versions pv ON pv.prompt_id = p.prompt_id
         WHERE p.team_id = $1 AND p.name = $2 AND pv.is_live = TRUE
         ORDER BY pv.version DESC
         LIMIT 1`,
        [teamId, promptRef],
      );
      row = res.rows[0] ?? null;
      setBounded(cache, cacheKey, { value: row, expiresAt: now + ttlMs });
    }
    if (!row) return null;
    const rendered = row.template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_m, k: string) =>
      Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : `{{${k}}}`,
    );
    return { version: String(row.version), rendered };
  };

  return { resolve, invalidate };
}
