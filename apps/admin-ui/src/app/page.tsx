'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { BudgetMeter, EmptyState, ErrorBanner, formatInrBudget, formatInrMicro, formatTokens, PageHeader, StatusBadge } from '@/components/ui';
import { LatencySpendChart, type LatencyPoint } from '@/components/latency-spend-chart';
import { RoutingTopologyCanvas, type LiveTraceEvent } from '@/components/routing-topology';
import { SpringNumber } from '@/components/spring-number';

interface MetricsPayload {
  total_requests: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  p95_overhead_ms: number;
  error_rate: number;
  cache_hit_rate: number;
  total_spend_inr: number;
  spend_by_team: Array<{ team_id: string; spend_micro_inr?: string; spend_inr: number }>;
}

interface TeamSummary {
  team_id: string;
  name: string;
  budget_micro_inr: string;
  spent_micro_inr: string;
  token_budget: string | null;
  tokens_used: string;
}

interface TraceRowLite {
  total_latency_ms: number;
  gateway_overhead_ms: number;
  is_shadow: boolean;
  created_at: string;
}

interface BreakerState {
  id: string;
  state: 'closed' | 'open' | 'half_open';
  failures: number;
}

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0;
}

function bucketTraces(rows: TraceRowLite[]): LatencyPoint[] {
  const primary = rows.filter((r) => !r.is_shadow).reverse();
  if (!primary.length) return [];
  const groups = new Map<string, { lats: number[]; ovs: number[] }>();
  for (const r of primary) {
    const dt = new Date(r.created_at);
    const label = Number.isNaN(dt.getTime())
      ? 'now'
      : dt.toLocaleTimeString('en-IN', { hour12: false, hour: '2-digit', minute: '2-digit' });
    const g = groups.get(label) ?? { lats: [], ovs: [] };
    g.lats.push(Number(r.total_latency_ms) || 0);
    g.ovs.push(Number(r.gateway_overhead_ms) || 0);
    groups.set(label, g);
  }
  return [...groups.entries()].slice(-16).map(([label, g]) => ({
    label,
    p50: Number(pct(g.lats, 50).toFixed(1)),
    p95: Number(pct(g.lats, 95).toFixed(1)),
    overhead: Number(pct(g.ovs, 95).toFixed(2)),
  }));
}

export default function OverviewPage() {
  const [metrics, setMetrics] = useState<MetricsPayload | null>(null);
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [breakers, setBreakers] = useState<BreakerState[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [series, setSeries] = useState<LatencyPoint[]>([]);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const [mRes, hRes, tRes, trRes] = await Promise.all([
        fetch('/api/metrics'),
        fetch('/healthz'),
        fetch('/api/teams'),
        fetch('/api/traces?limit=100'),
      ]);
      const errs: string[] = [];
      if (mRes.ok) {
        setMetrics((await mRes.json()) as MetricsPayload);
      } else {
        errs.push(`Metrics returned HTTP ${mRes.status}`);
      }
      if (hRes.ok) {
        const health = (await hRes.json()) as { providers?: BreakerState[] };
        setBreakers(health.providers ?? []);
      } else {
        errs.push(`Health returned HTTP ${hRes.status}`);
      }
      if (tRes.ok) {
        const teamData = (await tRes.json()) as { teams?: TeamSummary[] };
        setTeams(teamData.teams ?? []);
      }
      if (trRes.ok) {
        const trData = (await trRes.json()) as { traces?: TraceRowLite[] };
        const pts = bucketTraces(trData.traces ?? []);
        if (pts.length > 0) setSeries(pts);
      }
      setError(errs.length > 0 ? errs.join(' · ') : null);
    } catch {
      setError('Control plane unreachable — if hosted on Render Free, wait ~50 s for wake-up and refresh (or start Docker Compose locally)');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (refreshTimerRef.current !== null) clearTimeout(refreshTimerRef.current);
    };
  }, [load]);

  const handleLiveEvent = useCallback(
    (_evt: LiveTraceEvent) => {
      if (refreshTimerRef.current !== null) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        void load();
      }, 450);
    },
    [load],
  );

  const teamMap = useMemo(() => new Map(teams.map((t) => [t.team_id, t])), [teams]);
  const fmtMs1 = useCallback((n: number) => `${n.toFixed(1)} ms`, []);
  const fmtPct = useCallback((n: number) => `${n.toFixed(1)}%`, []);
  const fmtInr4 = useCallback((n: number) => formatInrMicro(Math.round(n * 1_000_000)), []);

  const topSpend = useMemo(() => {
    const rows = metrics?.spend_by_team ?? [];
    return [...rows].sort((a, b) => b.spend_inr - a.spend_inr).slice(0, 6);
  }, [metrics]);
  const maxSpendInr = Math.max(0.0001, ...topSpend.map((r) => r.spend_inr));
  const totalTokensUsed = useMemo(
    () => teams.reduce((sum, t) => sum + (Number(t.tokens_used) || 0), 0),
    [teams],
  );
  const cappedTeamsCount = useMemo(
    () => teams.filter((t) => t.token_budget !== null && t.token_budget !== undefined).length,
    [teams],
  );

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
      <PageHeader
        title="Overview"
        subtitle="Multi-provider switchboard, semantic cache, PII firewall, and per-team INR & token budgets"
        action={
          <button
            type="button"
            onClick={() => { setLoading(true); void load(); }}
            className="min-h-[32px] rounded-[6px] border border-border-default bg-surface px-3 py-1 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors"
          >
            Refresh
          </button>
        }
      />
      {error ? <ErrorBanner message={error} /> : null}

      <RoutingTopologyCanvas onEvent={handleLiveEvent} />

      {/* Unified hairline telemetry strip — avoids generic 4-card dashboard soup */}
      <div className="mb-5 grid grid-cols-1 divide-y divide-border-subtle rounded-[8px] border border-border-subtle bg-surface sm:grid-cols-2 lg:grid-cols-4 sm:divide-y-0 sm:divide-x">
        <div className="px-5 py-4">
          <div className="text-[12px] text-muted">p95 gateway overhead</div>
          <div className="mt-1.5 font-mono text-[24px] font-medium leading-none tabular tracking-[-0.025em] text-primary">
            {loading || !metrics ? '—' : <SpringNumber value={metrics.p95_overhead_ms} format={fmtMs1} />}
          </div>
          <div className="mt-1.5 text-[11px] text-secondary">
            {metrics
              ? `${metrics.p95_overhead_ms < 50 ? 'Within' : 'Above'} 50 ms target`
              : 'Target under 50 ms'}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-[12px] text-muted">p50 / p95 latency</div>
          <div className="mt-1.5 font-mono text-[24px] font-medium leading-none tabular tracking-[-0.025em] text-primary">
            {loading || !metrics ? '—' : `${metrics.p50_latency_ms.toFixed(0)} / ${metrics.p95_latency_ms.toFixed(0)} ms`}
          </div>
          <div className="mt-1.5 text-[11px] text-secondary">
            {metrics ? `${metrics.total_requests} requests · ${(metrics.error_rate * 100).toFixed(1)}% errors` : 'Waiting for telemetry'}
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-[12px] text-muted">Cache hit rate</div>
          <div className="mt-1.5 font-mono text-[24px] font-medium leading-none tabular tracking-[-0.025em] text-primary">
            {loading || !metrics ? '—' : <SpringNumber value={metrics.cache_hit_rate * 100} format={fmtPct} />}
          </div>
          <div className="mt-1.5 text-[11px] text-secondary">
            {formatTokens(totalTokensUsed)} tokens · {cappedTeamsCount} capped teams
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-[12px] text-muted">Total spend</div>
          <div className="mt-1.5 font-mono text-[24px] font-medium leading-none tabular tracking-[-0.025em] text-primary">
            {loading || !metrics ? '—' : <SpringNumber value={metrics.total_spend_inr} format={fmtInr4} />}
          </div>
          <div className="mt-1.5 text-[11px] text-secondary">
            {metrics ? `${metrics.spend_by_team.length} active teams in SQL` : 'Waiting for telemetry'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div>
          <LatencySpendChart points={series} />
        </div>

        <div className="divide-y divide-border-subtle rounded-[8px] border border-border-subtle bg-surface overflow-hidden">
          <div className="p-5">
            <h2 className="text-[13px] font-medium text-primary mb-3">Provider circuits</h2>
            {loading ? (
              <p className="text-[12px] text-muted">Loading circuit status...</p>
            ) : breakers.length === 0 ? (
              <p className="text-[12px] text-muted">Configured providers idle and closed</p>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {breakers.map((b) => (
                  <li key={b.id} className="flex items-center justify-between py-2 first:pt-0 last:pb-0 text-[12px]">
                    <span className="font-mono text-secondary">{b.id}</span>
                    <StatusBadge
                      label={`${b.state}${b.failures > 0 ? ` (${b.failures})` : ''}`}
                      tone={b.state === 'closed' ? 'ok' : b.state === 'half_open' ? 'warn' : 'err'}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="p-5">
            <h2 className="text-[13px] font-medium text-primary mb-3">Spend by team</h2>
            {loading ? (
              <p className="text-[12px] text-muted">Loading spend...</p>
            ) : error && !metrics ? null : topSpend.length === 0 ? (
              <EmptyState
                title="No spend recorded"
                description="Press Replay burst or send a completion to /v1/chat/completions"
              />
            ) : (
              <ul className="space-y-3">
                {topSpend.map((row, idx) => {
                  const meta = teamMap.get(row.team_id);
                  const budgetInr = meta ? Number(meta.budget_micro_inr) / 1_000_000 : null;
                  return (
                    <li key={row.team_id} className="space-y-1">
                      <div className="flex items-center justify-between gap-3 text-[12px]">
                        <span className="text-primary truncate">{meta?.name ?? row.team_id}</span>
                        <span className="font-mono tabular text-secondary">
                          {formatInrBudget(row.spend_inr)}
                        </span>
                      </div>
                      {budgetInr !== null ? (
                        <BudgetMeter used={row.spend_inr} limit={budgetInr} />
                      ) : (
                        <div className="h-1 w-full overflow-hidden rounded-[2px] bg-inset">
                          <div
                            className="h-full rounded-[2px]"
                            style={{
                              width: `${Math.max(4, (row.spend_inr / maxSpendInr) * 100)}%`,
                              backgroundColor: idx === 0 ? 'var(--accent)' : 'var(--chart-2)',
                            }}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
