import crypto from 'crypto';
import type { Pool } from 'pg';
import { inrToMicro, microToInr } from '@tomato/contracts';

export type RoutePolicy = 'cheapest' | 'fastest' | 'best_quality';

export interface TeamRecord {
  team_id: string;
  name: string;
  budget_micro_inr: string;
  spent_micro_inr: string;
  token_budget: string | null;
  tokens_used: string;
  rpm: number;
  blocked_topics: string[];
  route_policy: RoutePolicy;
  shadow_enabled: boolean;
  shadow_provider: string | null;
  shadow_sample_rate: number;
  pii_mode: 'redact' | 'off';
  config_version: number;
  created_at: string;
}

export interface ApiKeyRecord {
  kid: string;
  key_hmac: string;
  team_id: string;
  label: string | null;
  rpm_limit: number | null;
  is_active: boolean;
  revoked_at: string | null;
  created_at: string;
}

export interface PromptVersionRecord {
  prompt_version_id: string;
  prompt_id: string;
  version: number;
  template: string;
  variables: string[];
  is_live: boolean;
  created_at: string;
}

export interface PromptRecord {
  prompt_id: string;
  team_id: string;
  name: string;
  description: string | null;
  versions: PromptVersionRecord[];
  created_at: string;
}

export interface EvalCase {
  id: string;
  variables: Record<string, string>;
  expected_substring?: string;
  expected_json_keys?: string[];
}

export interface EvalDatasetRecord {
  dataset_id: string;
  team_id: string;
  name: string;
  description: string | null;
  cases: EvalCase[];
  created_at: string;
}

export interface EvalRunRecord {
  eval_run_id: string;
  team_id: string;
  dataset_id: string;
  prompt_id: string;
  v_from: number;
  v_to: number;
  models: string[];
  status: string;
  summary: Record<string, unknown> | null;
  created_at: string;
  finished_at: string | null;
}

export interface TraceRow {
  event_id: string;
  trace_id: string;
  parent_trace_id: string | null;
  request_id: string;
  team_id: string;
  route_policy: string;
  requested_model: string;
  resolved_model: string;
  provider: string;
  status_code: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_micro_inr: number;
  total_latency_ms: number;
  gateway_overhead_ms: number;
  cache_hit: boolean;
  fallback_chain: string[];
  chaos_injected: boolean;
  pii_redacted_count: number;
  prompt_version: string | null;
  is_shadow: boolean;
  error_code: string | null;
  created_at: string;
}

export interface ControlPlaneStore {
  createTeam(input: {
    name: string;
    budget_inr?: number;
    token_budget?: number | null;
    rpm?: number;
    blocked_topics?: string[];
    route_policy?: RoutePolicy;
  }): Promise<TeamRecord>;
  listTeams(): Promise<TeamRecord[]>;
  updateTeam(
    teamId: string,
    patch: Partial<{
      name: string;
      budget_inr: number;
      token_budget: number | null;
      rpm: number;
      blocked_topics: string[];
      route_policy: RoutePolicy;
      shadow_enabled: boolean;
      shadow_provider: string | null;
      shadow_sample_rate: number;
      pii_mode: 'redact' | 'off';
    }>,
  ): Promise<TeamRecord | null>;
  createApiKey(input: {
    team_id: string;
    pepper: string;
    label?: string;
    rpm_limit?: number | null;
  }): Promise<{ api_key: string; record: ApiKeyRecord }>;
  listApiKeys(teamId: string): Promise<Array<Omit<ApiKeyRecord, 'key_hmac'>>>;
  revokeApiKey(kid: string): Promise<boolean>;
  createPrompt(input: { team_id: string; name: string; description?: string; template: string; variables?: string[] }): Promise<PromptRecord>;
  addPromptVersion(promptId: string, input: { template: string; variables?: string[] }): Promise<PromptVersionRecord | null>;
  promotePromptVersion(promptId: string, version: number): Promise<PromptVersionRecord | null>;
  listPrompts(teamId?: string): Promise<PromptRecord[]>;
  createDataset(input: { team_id: string; name: string; description?: string; cases: EvalCase[] }): Promise<EvalDatasetRecord>;
  listDatasets(teamId?: string): Promise<EvalDatasetRecord[]>;
  createEvalRun(input: { team_id: string; dataset_id: string; prompt_id: string; v_from: number; v_to: number; models: string[] }): Promise<EvalRunRecord>;
  listEvalRuns(teamId?: string): Promise<EvalRunRecord[]>;
  getEvalRun(runId: string): Promise<EvalRunRecord | null>;
  listTraces(filter: { team_id?: string; trace_id?: string; provider?: string; is_shadow?: boolean; limit?: number }): Promise<TraceRow[]>;
  getTraceWaterfall(traceId: string, teamId?: string): Promise<TraceRow[]>;
  getAggregatedMetrics?(teamId?: string): Promise<ReturnType<typeof computeMetrics>>;
  getAggregatedShadowReport?(teamId?: string): Promise<ReturnType<typeof computeShadowReport>>;
}

export function hashApiKey(rawKey: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(rawKey).digest('hex');
}

export function extractTemplateVars(template: string): string[] {
  const vars = new Set<string>();
  const re = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    if (m[1]) vars.add(m[1]);
  }
  return [...vars];
}

export function renderPromptTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : `{{${key}}}`,
  );
}

export function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

export function computeMetrics(traces: TraceRow[]) {
  const primary = traces.filter((t) => !t.is_shadow);
  const latencies = primary.map((t) => t.total_latency_ms);
  const overheads = primary.map((t) => t.gateway_overhead_ms);
  const errors = primary.filter((t) => t.status_code >= 400).length;
  const cacheHits = primary.filter((t) => t.cache_hit).length;
  const spendByTeamMap = new Map<string, bigint>();
  let totalMicro = 0n;
  for (const t of primary) {
    const c = BigInt(Math.max(0, Math.round(t.cost_micro_inr)));
    totalMicro += c;
    spendByTeamMap.set(t.team_id, (spendByTeamMap.get(t.team_id) ?? 0n) + c);
  }
  const spend_by_team = [...spendByTeamMap.entries()].map(([team_id, micro]) => ({
    team_id,
    spend_micro_inr: micro.toString(),
    spend_inr: microToInr(micro),
  }));
  return {
    total_requests: primary.length,
    p50_latency_ms: computePercentile(latencies, 50),
    p95_latency_ms: computePercentile(latencies, 95),
    p95_overhead_ms: computePercentile(overheads, 95),
    error_rate: primary.length === 0 ? 0 : Number((errors / primary.length).toFixed(4)),
    cache_hit_rate: primary.length === 0 ? 0 : Number((cacheHits / primary.length).toFixed(4)),
    total_spend_micro_inr: totalMicro.toString(),
    total_spend_inr: microToInr(totalMicro),
    spend_by_team,
  };
}

export function computeShadowReport(traces: TraceRow[]) {
  const shadows = traces.filter((t) => t.is_shadow);
  const primaryByReq = new Map<string, TraceRow>();
  for (const t of traces) {
    if (!t.is_shadow) primaryByReq.set(t.request_id, t);
  }
  const pairs = shadows.map((s) => ({
    shadow: s,
    primary: primaryByReq.get(s.request_id.replace(/:shadow$/, '')),
  }));
  const avg = (xs: number[]) => {
    const nums = xs.map((x) => Number(x)).filter((x) => Number.isFinite(x));
    return nums.length === 0 ? 0 : Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
  };
  const shadowLat = avg(shadows.map((s) => Number(s.total_latency_ms)));
  const primaryLat = avg(pairs.map((p) => Number(p.primary?.total_latency_ms ?? 0)).filter((x) => x > 0));
  const shadowCost = avg(shadows.map((s) => Number(s.cost_micro_inr)));
  const primaryCost = avg(pairs.map((p) => Number(p.primary?.cost_micro_inr ?? 0)));
  const shadowErr = shadows.length === 0 ? 0 : shadows.filter((s) => s.status_code >= 400).length / shadows.length;
  return {
    shadow_requests: shadows.length,
    matched_pairs: pairs.filter((p) => Boolean(p.primary)).length,
    avg_primary_latency_ms: primaryLat,
    avg_shadow_latency_ms: shadowLat,
    latency_delta_ms: Number((shadowLat - primaryLat).toFixed(2)),
    avg_primary_cost_inr: microToInr(Math.round(primaryCost)),
    avg_shadow_cost_inr: microToInr(Math.round(shadowCost)),
    cost_delta_inr: Number((microToInr(Math.round(shadowCost)) - microToInr(Math.round(primaryCost))).toFixed(6)),
    shadow_error_rate: Number(shadowErr.toFixed(4)),
    samples: pairs.slice(0, 20).map((p) => ({
      trace_id: p.shadow.trace_id,
      primary_provider: p.primary?.provider ?? 'unknown',
      shadow_provider: p.shadow.provider,
      shadow_model: p.shadow.resolved_model,
      primary_latency_ms: p.primary?.total_latency_ms ?? 0,
      shadow_latency_ms: p.shadow.total_latency_ms,
      shadow_status: p.shadow.status_code,
    })),
  };
}

export class InMemoryControlPlaneStore implements ControlPlaneStore {
  public teams = new Map<string, TeamRecord>();
  public keys = new Map<string, ApiKeyRecord>();
  public prompts = new Map<string, PromptRecord>();
  public datasets = new Map<string, EvalDatasetRecord>();
  public evalRuns = new Map<string, EvalRunRecord>();
  public traces: TraceRow[] = [];

  async createTeam(input: {
    name: string;
    budget_inr?: number;
    token_budget?: number | null;
    rpm?: number;
    blocked_topics?: string[];
    route_policy?: RoutePolicy;
  }): Promise<TeamRecord> {
    const team: TeamRecord = {
      team_id: `team_${crypto.randomBytes(6).toString('hex')}`,
      name: input.name,
      budget_micro_inr: inrToMicro(input.budget_inr ?? 1000).toString(),
      spent_micro_inr: '0',
      token_budget: input.token_budget === undefined || input.token_budget === null ? null : String(input.token_budget),
      tokens_used: '0',
      rpm: input.rpm ?? 60,
      blocked_topics: input.blocked_topics ?? [],
      route_policy: input.route_policy ?? 'cheapest',
      shadow_enabled: false,
      shadow_provider: null,
      shadow_sample_rate: 0,
      pii_mode: 'redact',
      config_version: 1,
      created_at: new Date().toISOString(),
    };
    this.teams.set(team.team_id, team);
    return { ...team };
  }

  async listTeams(): Promise<TeamRecord[]> {
    return [...this.teams.values()].map((t) => ({ ...t }));
  }

  async updateTeam(teamId: string, patch: Parameters<ControlPlaneStore['updateTeam']>[1]): Promise<TeamRecord | null> {
    const existing = this.teams.get(teamId);
    if (!existing) return null;
    const updated: TeamRecord = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.budget_inr !== undefined ? { budget_micro_inr: inrToMicro(patch.budget_inr).toString() } : {}),
      ...(patch.token_budget !== undefined
        ? { token_budget: patch.token_budget === null ? null : String(patch.token_budget) }
        : {}),
      ...(patch.rpm !== undefined ? { rpm: patch.rpm } : {}),
      ...(patch.blocked_topics !== undefined ? { blocked_topics: patch.blocked_topics } : {}),
      ...(patch.route_policy !== undefined ? { route_policy: patch.route_policy } : {}),
      ...(patch.shadow_enabled !== undefined ? { shadow_enabled: patch.shadow_enabled } : {}),
      ...(patch.shadow_provider !== undefined ? { shadow_provider: patch.shadow_provider } : {}),
      ...(patch.shadow_sample_rate !== undefined ? { shadow_sample_rate: patch.shadow_sample_rate } : {}),
      ...(patch.pii_mode !== undefined ? { pii_mode: patch.pii_mode } : {}),
      config_version: existing.config_version + 1,
    };
    this.teams.set(teamId, updated);
    return { ...updated };
  }

  async createApiKey(input: { team_id: string; pepper: string; label?: string; rpm_limit?: number | null }) {
    const kid = crypto.randomBytes(4).toString('hex');
    const secret = crypto.randomBytes(16).toString('hex');
    const api_key = `tm_live_${kid}_${secret}`;
    const record: ApiKeyRecord = {
      kid,
      key_hmac: hashApiKey(api_key, input.pepper),
      team_id: input.team_id,
      label: input.label ?? null,
      rpm_limit: input.rpm_limit ?? null,
      is_active: true,
      revoked_at: null,
      created_at: new Date().toISOString(),
    };
    this.keys.set(kid, record);
    return { api_key, record: { ...record } };
  }

  async listApiKeys(teamId: string): Promise<Array<Omit<ApiKeyRecord, 'key_hmac'>>> {
    return [...this.keys.values()]
      .filter((k) => k.team_id === teamId)
      .map(({ key_hmac: _h, ...rest }) => rest);
  }

  async revokeApiKey(kid: string): Promise<boolean> {
    const k = this.keys.get(kid);
    if (!k) return false;
    k.is_active = false;
    k.revoked_at = new Date().toISOString();
    return true;
  }

  async createPrompt(input: { team_id: string; name: string; description?: string; template: string; variables?: string[] }): Promise<PromptRecord> {
    const prompt_id = `prm_${crypto.randomBytes(5).toString('hex')}`;
    const now = new Date().toISOString();
    const version: PromptVersionRecord = {
      prompt_version_id: `prmv_${crypto.randomBytes(5).toString('hex')}`,
      prompt_id,
      version: 1,
      template: input.template,
      variables: input.variables ?? extractTemplateVars(input.template),
      is_live: true,
      created_at: now,
    };
    const prompt: PromptRecord = {
      prompt_id,
      team_id: input.team_id,
      name: input.name,
      description: input.description ?? null,
      versions: [version],
      created_at: now,
    };
    this.prompts.set(prompt_id, prompt);
    return structuredClone(prompt);
  }

  async addPromptVersion(promptId: string, input: { template: string; variables?: string[] }): Promise<PromptVersionRecord | null> {
    const prompt = this.prompts.get(promptId);
    if (!prompt) return null;
    const nextVersion = prompt.versions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
    const pv: PromptVersionRecord = {
      prompt_version_id: `prmv_${crypto.randomBytes(5).toString('hex')}`,
      prompt_id: promptId,
      version: nextVersion,
      template: input.template,
      variables: input.variables ?? extractTemplateVars(input.template),
      is_live: false,
      created_at: new Date().toISOString(),
    };
    prompt.versions.push(pv);
    return { ...pv };
  }

  async promotePromptVersion(promptId: string, version: number): Promise<PromptVersionRecord | null> {
    const prompt = this.prompts.get(promptId);
    if (!prompt) return null;
    const target = prompt.versions.find((v) => v.version === version);
    if (!target) return null;
    for (const v of prompt.versions) v.is_live = v.version === version;
    return { ...target };
  }

  async listPrompts(teamId?: string): Promise<PromptRecord[]> {
    return [...this.prompts.values()]
      .filter((p) => !teamId || p.team_id === teamId)
      .map((p) => structuredClone(p));
  }

  async createDataset(input: { team_id: string; name: string; description?: string; cases: EvalCase[] }): Promise<EvalDatasetRecord> {
    const ds: EvalDatasetRecord = {
      dataset_id: `ds_${crypto.randomBytes(5).toString('hex')}`,
      team_id: input.team_id,
      name: input.name,
      description: input.description ?? null,
      cases: input.cases,
      created_at: new Date().toISOString(),
    };
    this.datasets.set(ds.dataset_id, ds);
    return structuredClone(ds);
  }

  async listDatasets(teamId?: string): Promise<EvalDatasetRecord[]> {
    return [...this.datasets.values()].filter((d) => !teamId || d.team_id === teamId).map((d) => structuredClone(d));
  }

  async createEvalRun(input: { team_id: string; dataset_id: string; prompt_id: string; v_from: number; v_to: number; models: string[] }): Promise<EvalRunRecord> {
    const run: EvalRunRecord = {
      eval_run_id: `eval_${crypto.randomBytes(5).toString('hex')}`,
      team_id: input.team_id,
      dataset_id: input.dataset_id,
      prompt_id: input.prompt_id,
      v_from: input.v_from,
      v_to: input.v_to,
      models: input.models,
      status: 'queued',
      summary: null,
      created_at: new Date().toISOString(),
      finished_at: null,
    };
    this.evalRuns.set(run.eval_run_id, run);
    return structuredClone(run);
  }

  async listEvalRuns(teamId?: string): Promise<EvalRunRecord[]> {
    return [...this.evalRuns.values()].filter((r) => !teamId || r.team_id === teamId).map((r) => structuredClone(r));
  }

  async getEvalRun(runId: string): Promise<EvalRunRecord | null> {
    const r = this.evalRuns.get(runId);
    return r ? structuredClone(r) : null;
  }

  async listTraces(filter: { team_id?: string; trace_id?: string; provider?: string; is_shadow?: boolean; limit?: number }): Promise<TraceRow[]> {
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 200);
    return this.traces
      .filter((t) => {
        if (filter.team_id && t.team_id !== filter.team_id) return false;
        if (filter.trace_id && t.trace_id !== filter.trace_id && t.parent_trace_id !== filter.trace_id) return false;
        if (filter.provider && t.provider !== filter.provider) return false;
        if (filter.is_shadow !== undefined && t.is_shadow !== filter.is_shadow) return false;
        return true;
      })
      .slice(-limit)
      .reverse();
  }

  async getTraceWaterfall(traceId: string, teamId?: string): Promise<TraceRow[]> {
    return this.traces
      .filter((t) => (t.trace_id === traceId || t.parent_trace_id === traceId) && (!teamId || t.team_id === teamId))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
}

/** Parameterized Postgres Control Plane Store for Docker Compose / production. */
export class PgControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly pool: Pool) {}

  async createTeam(input: { name: string; budget_inr?: number; token_budget?: number | null; rpm?: number; blocked_topics?: string[]; route_policy?: RoutePolicy }): Promise<TeamRecord> {
    const teamId = `team_${crypto.randomBytes(6).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO teams (team_id, name, budget_micro_inr, token_budget, rpm, blocked_topics, route_policy)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING team_id, name, budget_micro_inr::text, spent_micro_inr::text, token_budget::text, tokens_used::text, rpm, blocked_topics,
         route_policy, shadow_enabled, shadow_provider, shadow_sample_rate::float, pii_mode, config_version, created_at`,
      [teamId, input.name, inrToMicro(input.budget_inr ?? 1000).toString(), input.token_budget ?? null, input.rpm ?? 60, input.blocked_topics ?? [], input.route_policy ?? 'cheapest'],
    );
    return res.rows[0] as TeamRecord;
  }

  async listTeams(): Promise<TeamRecord[]> {
    const res = await this.pool.query(
      `SELECT team_id, name, budget_micro_inr::text, spent_micro_inr::text, token_budget::text, tokens_used::text, rpm, blocked_topics,
         route_policy, shadow_enabled, shadow_provider, shadow_sample_rate::float, pii_mode, config_version, created_at
       FROM teams ORDER BY created_at DESC LIMIT 200`,
    );
    return res.rows as TeamRecord[];
  }

  async updateTeam(teamId: string, patch: Parameters<ControlPlaneStore['updateTeam']>[1]): Promise<TeamRecord | null> {
    const sets: string[] = ['config_version = config_version + 1', 'updated_at = NOW()'];
    const vals: unknown[] = [];
    const push = (col: string, val: unknown) => {
      vals.push(val);
      sets.push(`${col} = $${vals.length}`);
    };
    if (patch.name !== undefined) push('name', patch.name);
    if (patch.budget_inr !== undefined) push('budget_micro_inr', inrToMicro(patch.budget_inr).toString());
    if (patch.token_budget !== undefined) push('token_budget', patch.token_budget === null ? null : String(patch.token_budget));
    if (patch.rpm !== undefined) push('rpm', patch.rpm);
    if (patch.blocked_topics !== undefined) push('blocked_topics', patch.blocked_topics);
    if (patch.route_policy !== undefined) push('route_policy', patch.route_policy);
    if (patch.shadow_enabled !== undefined) push('shadow_enabled', patch.shadow_enabled);
    if (patch.shadow_provider !== undefined) push('shadow_provider', patch.shadow_provider);
    if (patch.shadow_sample_rate !== undefined) push('shadow_sample_rate', patch.shadow_sample_rate);
    if (patch.pii_mode !== undefined) push('pii_mode', patch.pii_mode);
    vals.push(teamId);
    const res = await this.pool.query(
      `UPDATE teams SET ${sets.join(', ')} WHERE team_id = $${vals.length}
       RETURNING team_id, name, budget_micro_inr::text, spent_micro_inr::text, token_budget::text, tokens_used::text, rpm, blocked_topics,
         route_policy, shadow_enabled, shadow_provider, shadow_sample_rate::float, pii_mode, config_version, created_at`,
      vals,
    );
    return (res.rows[0] as TeamRecord) ?? null;
  }

  async createApiKey(input: { team_id: string; pepper: string; label?: string; rpm_limit?: number | null }) {
    const kid = crypto.randomBytes(4).toString('hex');
    const secret = crypto.randomBytes(16).toString('hex');
    const api_key = `tm_live_${kid}_${secret}`;
    const hmac = hashApiKey(api_key, input.pepper);
    const res = await this.pool.query(
      `INSERT INTO api_keys (kid, key_hmac, team_id, label, rpm_limit) VALUES ($1,$2,$3,$4,$5)
       RETURNING kid, key_hmac, team_id, label, rpm_limit, is_active, revoked_at, created_at`,
      [kid, hmac, input.team_id, input.label ?? null, input.rpm_limit ?? null],
    );
    return { api_key, record: res.rows[0] as ApiKeyRecord };
  }

  async listApiKeys(teamId: string): Promise<Array<Omit<ApiKeyRecord, 'key_hmac'>>> {
    const res = await this.pool.query(
      `SELECT kid, team_id, label, rpm_limit, is_active, revoked_at, created_at FROM api_keys WHERE team_id = $1 ORDER BY created_at DESC`,
      [teamId],
    );
    return res.rows as Array<Omit<ApiKeyRecord, 'key_hmac'>>;
  }

  async revokeApiKey(kid: string): Promise<boolean> {
    const res = await this.pool.query(`UPDATE api_keys SET is_active = FALSE, revoked_at = NOW() WHERE kid = $1`, [kid]);
    return (res.rowCount ?? 0) > 0;
  }

  async createPrompt(input: { team_id: string; name: string; description?: string; template: string; variables?: string[] }): Promise<PromptRecord> {
    const pid = `prm_${crypto.randomBytes(5).toString('hex')}`;
    const pvid = `prmv_${crypto.randomBytes(5).toString('hex')}`;
    const vars = input.variables ?? extractTemplateVars(input.template);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO prompts (prompt_id, team_id, name, description) VALUES ($1,$2,$3,$4)`, [pid, input.team_id, input.name, input.description ?? null]);
      const vres = await client.query(
        `INSERT INTO prompt_versions (prompt_version_id, prompt_id, version, template, variables, is_live) VALUES ($1,$2,1,$3,$4,TRUE) RETURNING *`,
        [pvid, pid, input.template, vars],
      );
      const pres = await client.query(`SELECT created_at FROM prompts WHERE prompt_id = $1`, [pid]);
      await client.query('COMMIT');
      const createdAt = (pres.rows[0] as { created_at?: string } | undefined)?.created_at ?? new Date().toISOString();
      return { prompt_id: pid, team_id: input.team_id, name: input.name, description: input.description ?? null, versions: [vres.rows[0] as PromptVersionRecord], created_at: createdAt };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async addPromptVersion(promptId: string, input: { template: string; variables?: string[] }): Promise<PromptVersionRecord | null> {
    const vars = input.variables ?? extractTemplateVars(input.template);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await client.query(`SELECT prompt_id FROM prompts WHERE prompt_id = $1 FOR UPDATE`, [promptId]);
      if (!lock.rows[0]) {
        await client.query('ROLLBACK');
        return null;
      }
      const res = await client.query(
        `INSERT INTO prompt_versions (prompt_version_id, prompt_id, version, template, variables, is_live)
         SELECT $1, $2, COALESCE(MAX(version), 0) + 1, $3, $4, FALSE FROM prompt_versions WHERE prompt_id = $2
         RETURNING *`,
        [`prmv_${crypto.randomBytes(5).toString('hex')}`, promptId, input.template, vars],
      );
      await client.query('COMMIT');
      return (res.rows[0] as PromptVersionRecord) ?? null;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async promotePromptVersion(promptId: string, version: number): Promise<PromptVersionRecord | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT prompt_id FROM prompts WHERE prompt_id = $1 FOR UPDATE`, [promptId]);
      const exists = await client.query(`SELECT * FROM prompt_versions WHERE prompt_id = $1 AND version = $2`, [promptId, version]);
      if (!exists.rows[0]) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query(`UPDATE prompt_versions SET is_live = FALSE WHERE prompt_id = $1 AND is_live = TRUE`, [promptId]);
      await client.query(`UPDATE prompt_versions SET is_live = TRUE WHERE prompt_id = $1 AND version = $2`, [promptId, version]);
      const updated = await client.query(`SELECT * FROM prompt_versions WHERE prompt_id = $1 AND version = $2`, [promptId, version]);
      await client.query('COMMIT');
      return updated.rows[0] as PromptVersionRecord;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async listPrompts(teamId?: string): Promise<PromptRecord[]> {
    const pres = teamId
      ? await this.pool.query(`SELECT * FROM prompts WHERE team_id = $1 ORDER BY created_at DESC`, [teamId])
      : await this.pool.query(`SELECT * FROM prompts ORDER BY created_at DESC`);
    const vres = teamId
      ? await this.pool.query(
          `SELECT pv.* FROM prompt_versions pv INNER JOIN prompts p ON p.prompt_id = pv.prompt_id WHERE p.team_id = $1 ORDER BY pv.version ASC`,
          [teamId],
        )
      : await this.pool.query(`SELECT * FROM prompt_versions ORDER BY version ASC`);
    const byPrompt = new Map<string, PromptVersionRecord[]>();
    for (const v of vres.rows as PromptVersionRecord[]) {
      const list = byPrompt.get(v.prompt_id) ?? [];
      list.push(v);
      byPrompt.set(v.prompt_id, list);
    }
    return (pres.rows as Omit<PromptRecord, 'versions'>[]).map((p) => ({
      ...p,
      versions: byPrompt.get(p.prompt_id) ?? [],
    }));
  }

  async createDataset(input: { team_id: string; name: string; description?: string; cases: EvalCase[] }): Promise<EvalDatasetRecord> {
    const id = `ds_${crypto.randomBytes(5).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO eval_datasets (dataset_id, team_id, name, description, cases_json)
       VALUES ($1,$2,$3,$4,$5::jsonb)
       RETURNING dataset_id, team_id, name, description, cases_json, created_at`,
      [id, input.team_id, input.name, input.description ?? null, JSON.stringify(input.cases)],
    );
    const r = res.rows[0] as { dataset_id: string; team_id: string; name: string; description: string | null; cases_json: EvalCase[]; created_at: string };
    return { dataset_id: r.dataset_id, team_id: r.team_id, name: r.name, description: r.description, cases: r.cases_json ?? input.cases, created_at: r.created_at };
  }

  async listDatasets(teamId?: string): Promise<EvalDatasetRecord[]> {
    const res = teamId
      ? await this.pool.query(`SELECT dataset_id, team_id, name, description, cases_json, created_at FROM eval_datasets WHERE team_id = $1 ORDER BY created_at DESC`, [teamId])
      : await this.pool.query(`SELECT dataset_id, team_id, name, description, cases_json, created_at FROM eval_datasets ORDER BY created_at DESC`);
    return res.rows.map((r: { dataset_id: string; team_id: string; name: string; description: string | null; cases_json: EvalCase[] | null; created_at: string }) => ({
      dataset_id: r.dataset_id,
      team_id: r.team_id,
      name: r.name,
      description: r.description,
      cases: Array.isArray(r.cases_json) ? r.cases_json : [],
      created_at: r.created_at,
    }));
  }

  async createEvalRun(input: { team_id: string; dataset_id: string; prompt_id: string; v_from: number; v_to: number; models: string[] }): Promise<EvalRunRecord> {
    const id = `eval_${crypto.randomBytes(5).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO eval_runs (eval_run_id, team_id, dataset_id, prompt_id, model, v_from, v_to, models_json, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'queued')
       RETURNING eval_run_id, team_id, dataset_id, prompt_id, v_from, v_to, models_json, status, summary_json, created_at, finished_at`,
      [id, input.team_id, input.dataset_id, input.prompt_id, input.models[0] ?? 'auto', input.v_from, input.v_to, JSON.stringify(input.models)],
    );
    const r = res.rows[0] as { eval_run_id: string; team_id: string; dataset_id: string; prompt_id: string | null; v_from: number; v_to: number; models_json: string[]; status: string; summary_json: Record<string, unknown> | null; created_at: string; finished_at: string | null };
    return { ...r, prompt_id: r.prompt_id ?? input.prompt_id, models: r.models_json ?? input.models, summary: r.summary_json ?? null };
  }

  async listEvalRuns(teamId?: string): Promise<EvalRunRecord[]> {
    const res = teamId
      ? await this.pool.query(`SELECT * FROM eval_runs WHERE team_id = $1 ORDER BY created_at DESC LIMIT 100`, [teamId])
      : await this.pool.query(`SELECT * FROM eval_runs ORDER BY created_at DESC LIMIT 100`);
    return res.rows.map((r: Record<string, unknown>) => ({
      eval_run_id: String(r.eval_run_id),
      team_id: String(r.team_id),
      dataset_id: String(r.dataset_id),
      prompt_id: String(r.prompt_id ?? r.prompt_version_id ?? ''),
      v_from: Number(r.v_from ?? 1),
      v_to: Number(r.v_to ?? 2),
      models: (r.models_json as string[]) ?? [String(r.model ?? 'auto')],
      status: String(r.status),
      summary: (r.summary_json as Record<string, unknown>) ?? null,
      created_at: String(r.created_at),
      finished_at: r.finished_at ? String(r.finished_at) : null,
    }));
  }

  async getEvalRun(runId: string): Promise<EvalRunRecord | null> {
    const res = await this.pool.query(`SELECT * FROM eval_runs WHERE eval_run_id = $1 LIMIT 1`, [runId]);
    const r = res.rows[0] as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      eval_run_id: String(r.eval_run_id),
      team_id: String(r.team_id),
      dataset_id: String(r.dataset_id),
      prompt_id: String(r.prompt_id ?? r.prompt_version_id ?? ''),
      v_from: Number(r.v_from ?? 1),
      v_to: Number(r.v_to ?? 2),
      models: (r.models_json as string[]) ?? [String(r.model ?? 'auto')],
      status: String(r.status),
      summary: (r.summary_json as Record<string, unknown>) ?? null,
      created_at: String(r.created_at),
      finished_at: r.finished_at ? String(r.finished_at) : null,
    };
  }

  async listTraces(filter: { team_id?: string; trace_id?: string; provider?: string; is_shadow?: boolean; limit?: number }): Promise<TraceRow[]> {
    const conds: string[] = [];
    const vals: unknown[] = [];
    if (filter.team_id) {
      vals.push(filter.team_id);
      conds.push(`team_id = $${vals.length}`);
    }
    if (filter.trace_id) {
      vals.push(filter.trace_id);
      conds.push(`(trace_id = $${vals.length} OR parent_trace_id = $${vals.length})`);
    }
    if (filter.provider) {
      vals.push(filter.provider);
      conds.push(`provider = $${vals.length}`);
    }
    if (filter.is_shadow !== undefined) {
      vals.push(filter.is_shadow);
      conds.push(`is_shadow = $${vals.length}`);
    }
    const rawLimit = filter.limit ?? 100;
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 200) : 100;
    vals.push(limit);
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await this.pool.query(
      `SELECT * FROM traces ${where} ORDER BY created_at DESC LIMIT $${vals.length}`,
      vals,
    );
    return res.rows.map((r) => coerceTraceRow(r as Record<string, unknown>));
  }

  async getTraceWaterfall(traceId: string, teamId?: string): Promise<TraceRow[]> {
    const res = teamId
      ? await this.pool.query(
          `SELECT * FROM traces WHERE (trace_id = $1 OR parent_trace_id = $1) AND team_id = $2 ORDER BY created_at ASC`,
          [traceId, teamId],
        )
      : await this.pool.query(
          `SELECT * FROM traces WHERE trace_id = $1 OR parent_trace_id = $1 ORDER BY created_at ASC`,
          [traceId],
        );
    return res.rows.map((r) => coerceTraceRow(r as Record<string, unknown>));
  }

  async getAggregatedMetrics(teamId?: string): Promise<ReturnType<typeof computeMetrics>> {
    const where = teamId ? 'WHERE is_shadow = FALSE AND team_id = $1' : 'WHERE is_shadow = FALSE';
    const vals = teamId ? [teamId] : [];
    const aggRes = await this.pool.query<{
      total_requests: string;
      p50_latency_ms: string | null;
      p95_latency_ms: string | null;
      p95_overhead_ms: string | null;
      errors: string;
      cache_hits: string;
      total_spend_micro_inr: string | null;
    }>(
      `SELECT
         COUNT(*)::text AS total_requests,
         percentile_cont(0.50) WITHIN GROUP (ORDER BY total_latency_ms)::text AS p50_latency_ms,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY total_latency_ms)::text AS p95_latency_ms,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY gateway_overhead_ms)::text AS p95_overhead_ms,
         COUNT(*) FILTER (WHERE status_code >= 400)::text AS errors,
         COUNT(*) FILTER (WHERE cache_hit = TRUE)::text AS cache_hits,
         COALESCE(SUM(cost_micro_inr), 0)::text AS total_spend_micro_inr
       FROM traces ${where}`,
      vals,
    );
    const teamRes = await this.pool.query<{ team_id: string; spend_micro_inr: string }>(
      `SELECT team_id, COALESCE(SUM(cost_micro_inr), 0)::text AS spend_micro_inr
       FROM traces ${where}
       GROUP BY team_id
       ORDER BY SUM(cost_micro_inr) DESC
       LIMIT 200`,
      vals,
    );
    const a = aggRes.rows[0];
    const total = Number(a?.total_requests ?? 0);
    const totalMicro = BigInt(a?.total_spend_micro_inr ?? '0');
    return {
      total_requests: total,
      p50_latency_ms: Number(Number(a?.p50_latency_ms ?? 0).toFixed(2)),
      p95_latency_ms: Number(Number(a?.p95_latency_ms ?? 0).toFixed(2)),
      p95_overhead_ms: Number(Number(a?.p95_overhead_ms ?? 0).toFixed(2)),
      error_rate: total === 0 ? 0 : Number((Number(a?.errors ?? 0) / total).toFixed(4)),
      cache_hit_rate: total === 0 ? 0 : Number((Number(a?.cache_hits ?? 0) / total).toFixed(4)),
      total_spend_micro_inr: totalMicro.toString(),
      total_spend_inr: microToInr(totalMicro),
      spend_by_team: teamRes.rows.map((r) => ({
        team_id: r.team_id,
        spend_micro_inr: r.spend_micro_inr,
        spend_inr: microToInr(BigInt(r.spend_micro_inr)),
      })),
    };
  }

  async getAggregatedShadowReport(teamId?: string): Promise<ReturnType<typeof computeShadowReport>> {
    const cond = teamId ? 'AND s.team_id = $1' : '';
    const vals = teamId ? [teamId] : [];
    const aggRes = await this.pool.query<{
      shadow_requests: string;
      matched_pairs: string;
      avg_primary_latency_ms: string | null;
      avg_shadow_latency_ms: string | null;
      avg_primary_cost_micro: string | null;
      avg_shadow_cost_micro: string | null;
      shadow_errors: string;
    }>(
      `SELECT
         COUNT(*)::text AS shadow_requests,
         COUNT(p.request_id)::text AS matched_pairs,
         AVG(p.total_latency_ms)::text AS avg_primary_latency_ms,
         AVG(s.total_latency_ms)::text AS avg_shadow_latency_ms,
         AVG(p.cost_micro_inr)::text AS avg_primary_cost_micro,
         AVG(s.cost_micro_inr)::text AS avg_shadow_cost_micro,
         COUNT(*) FILTER (WHERE s.status_code >= 400)::text AS shadow_errors
       FROM traces s
       LEFT JOIN traces p
         ON p.is_shadow = FALSE AND p.request_id = regexp_replace(s.request_id, ':shadow$', '')
       WHERE s.is_shadow = TRUE ${cond}`,
      vals,
    );
    const sampleRes = await this.pool.query<{
      trace_id: string;
      primary_provider: string | null;
      shadow_provider: string;
      shadow_model: string;
      primary_latency_ms: string | null;
      shadow_latency_ms: string;
      shadow_status: string;
    }>(
      `SELECT
         s.trace_id,
         p.provider AS primary_provider,
         s.provider AS shadow_provider,
         s.resolved_model AS shadow_model,
         p.total_latency_ms::text AS primary_latency_ms,
         s.total_latency_ms::text AS shadow_latency_ms,
         s.status_code::text AS shadow_status
       FROM traces s
       LEFT JOIN traces p
         ON p.is_shadow = FALSE AND p.request_id = regexp_replace(s.request_id, ':shadow$', '')
       WHERE s.is_shadow = TRUE ${cond}
       ORDER BY s.created_at DESC
       LIMIT 20`,
      vals,
    );
    const a = aggRes.rows[0];
    const shadowReqs = Number(a?.shadow_requests ?? 0);
    const primaryLat = Number(Number(a?.avg_primary_latency_ms ?? 0).toFixed(2));
    const shadowLat = Number(Number(a?.avg_shadow_latency_ms ?? 0).toFixed(2));
    const primaryCost = microToInr(Math.round(Number(a?.avg_primary_cost_micro ?? 0)));
    const shadowCost = microToInr(Math.round(Number(a?.avg_shadow_cost_micro ?? 0)));
    return {
      shadow_requests: shadowReqs,
      matched_pairs: Number(a?.matched_pairs ?? 0),
      avg_primary_latency_ms: primaryLat,
      avg_shadow_latency_ms: shadowLat,
      latency_delta_ms: Number((shadowLat - primaryLat).toFixed(2)),
      avg_primary_cost_inr: primaryCost,
      avg_shadow_cost_inr: shadowCost,
      cost_delta_inr: Number((shadowCost - primaryCost).toFixed(6)),
      shadow_error_rate: shadowReqs === 0 ? 0 : Number((Number(a?.shadow_errors ?? 0) / shadowReqs).toFixed(4)),
      samples: sampleRes.rows.map((r) => ({
        trace_id: r.trace_id,
        primary_provider: r.primary_provider ?? 'unknown',
        shadow_provider: r.shadow_provider,
        shadow_model: r.shadow_model,
        primary_latency_ms: Number(r.primary_latency_ms ?? 0),
        shadow_latency_ms: Number(r.shadow_latency_ms ?? 0),
        shadow_status: Number(r.shadow_status ?? 0),
      })),
    };
  }
}

function coerceTraceRow(raw: Record<string, unknown>): TraceRow {
  return {
    ...(raw as unknown as TraceRow),
    status_code: Number(raw.status_code ?? 0),
    prompt_tokens: Number(raw.prompt_tokens ?? 0),
    completion_tokens: Number(raw.completion_tokens ?? 0),
    cost_micro_inr: Number(raw.cost_micro_inr ?? 0),
    total_latency_ms: Number(raw.total_latency_ms ?? 0),
    gateway_overhead_ms: Number(raw.gateway_overhead_ms ?? 0),
    pii_redacted_count: Number(raw.pii_redacted_count ?? 0),
    fallback_chain: Array.isArray(raw.fallback_chain) ? raw.fallback_chain.map(String) : [],
    created_at: raw.created_at instanceof Date ? raw.created_at.toISOString() : String(raw.created_at),
  };
}
