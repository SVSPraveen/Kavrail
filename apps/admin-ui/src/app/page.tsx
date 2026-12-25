'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { EmptyState, ErrorBanner, formatInr, PageHeader, StatusBadge } from '@/components/ui';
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
  spend_by_team: Array<{ team_id: string; spend_inr: number }>;
}

interface BreakerState {
  id: string;
  state: 'closed' | 'open' | 'half_open';
  failures: number;
}

export default function OverviewPage() {
  const [metrics, setMetrics] = useState<MetricsPayload | null>(null);
  const [breakers, setBreakers] = useState<BreakerState[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [series, setSeries] = useState<LatencyPoint[]>([]);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const [mRes, hRes] = await Promise.all([fetch('/api/metrics'), fetch('/healthz')]);
      const errs: string[] = [];
      if (mRes.ok) {
        const m = (await mRes.json()) as MetricsPayload;
        setMetrics(m);
        if (m.total_requests > 0) {
          setSeries((prev) => {
            const label = new Date().toLocaleTimeString('en-IN', { hour12: false, minute: '2-digit', second: '2-digit' });
            const point: LatencyPoint = { label, p50: m.p50_latency_ms, p95: m.p95_latency_ms, overhead: m.p95_overhead_ms };
            const next = prev.length > 0 && prev[prev.length - 1]?.label === label
              ? [...prev.slice(0, -1), point]
              : [...prev, point];
            return next.slice(-16);
          });
        }
      } else {
        errs.push(`Metrics endpoint returned HTTP ${mRes.status}`);
      }
      if (hRes.ok) {
        const health = (await hRes.json()) as { providers?: BreakerState[] };
        setBreakers(health.providers ?? []);
      } else {
        errs.push(`Health endpoint returned HTTP ${hRes.status}`);
      }
      setError(errs.length > 0 ? errs.join(' · ') : null);
    } catch {
      setError('Control plane unreachable — start the stack with docker compose up to view live telemetry');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [load]);

  const handleLiveEvent = useCallback(
    (_evt: LiveTraceEvent) => {
      // Trailing 450ms debounce coalesces multi-probe bursts into one clean KPI/health refresh.
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        void load();
      }, 450);
    },
    [load],
  );

  const fmtMs1 = useCallback((n: number) => `${n.toFixed(1)} ms`, []);
  const fmtPct = useCallback((n: number) => `${n.toFixed(1)}%`, []);
  const fmtInr4 = useCallback((n: number) => formatInr(n, 4), []);

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
      <PageHeader
        title="Overview"
        subtitle="Fail-closed LLM switchboard, live failover topology, cache hit ratio, and INR spend"
        action={
          <button
            type="button"
            onClick={() => { setLoading(true); void load(); }}
            className="min-h-[36px] rounded-[8px] border border-border-default px-3 py-1.5 text-[13px] text-secondary hover:text-primary transition-colors"
          >
            Refresh
          </button>
        }
      />
      {error ? <ErrorBanner message={error} /> : null}

      <RoutingTopologyCanvas onEvent={handleLiveEvent} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-6">
        <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
          <div className="text-[13px] text-muted">p95 gateway overhead</div>
          <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular text-primary">
            {loading || !metrics ? '—' : <SpringNumber value={metrics.p95_overhead_ms} format={fmtMs1} />}
          </div>
          <div className="mt-2 text-[12px] text-secondary">Target under 50 ms at 50 streams</div>
        </div>

        <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
          <div className="text-[13px] text-muted">p50 / p95 latency</div>
          <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular text-primary">
            {loading || !metrics ? '—' : `${metrics.p50_latency_ms.toFixed(0)} / ${metrics.p95_latency_ms.toFixed(0)} ms`}
          </div>
          <div className="mt-2 text-[12px] text-secondary">
            {metrics ? `${metrics.total_requests} total requests` : 'Waiting for telemetry'}
          </div>
        </div>

        <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
          <div className="text-[13px] text-muted">Cache hit rate</div>
          <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular text-primary">
            {loading || !metrics ? '—' : <SpringNumber value={metrics.cache_hit_rate * 100} format={fmtPct} />}
          </div>
          <div className="mt-2 text-[12px] text-secondary">
            {metrics ? `Error rate ${(metrics.error_rate * 100).toFixed(1)}%` : 'Waiting for telemetry'}
          </div>
        </div>

        <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
          <div className="text-[13px] text-muted">Total spend</div>
          <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular text-primary">
            {loading || !metrics ? '—' : <SpringNumber value={metrics.total_spend_inr} format={fmtInr4} />}
          </div>
          <div className="mt-2 text-[12px] text-secondary">
            {metrics ? `${metrics.spend_by_team.length} active teams` : 'Waiting for telemetry'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <LatencySpendChart points={series} />
        </div>

        <div className="space-y-4">
          <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
            <h2 className="text-[15px] font-medium text-primary mb-3">Provider circuits</h2>
            {loading ? (
              <p className="text-[13px] text-muted">Loading circuit status...</p>
            ) : error && breakers.length === 0 ? (
              <p className="text-[13px] text-muted">Status unavailable</p>
            ) : breakers.length === 0 ? (
              <p className="text-[13px] text-muted">All configured providers idle and closed</p>
            ) : (
              <ul className="space-y-2">
                {breakers.map((b) => (
                  <li key={b.id} className="flex items-center justify-between text-[13px]">
                    <span className="font-mono text-secondary">{b.id}</span>
                    <StatusBadge
                      label={`cb:${b.state}`}
                      tone={b.state === 'closed' ? 'ok' : b.state === 'half_open' ? 'warn' : 'err'}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
            <h2 className="text-[15px] font-medium text-primary mb-3">Spend by team</h2>
            {loading ? (
              <p className="text-[13px] text-muted">Loading spend...</p>
            ) : error && !metrics ? null : !metrics || metrics.spend_by_team.length === 0 ? (
              <EmptyState
                title="No spend recorded"
                description="Press Replay demo burst above or send a completion to /v1/chat/completions"
              />
            ) : (
              <ul className="space-y-2">
                {metrics.spend_by_team.slice(0, 6).map((row) => (
                  <li key={row.team_id} className="flex items-center justify-between gap-3 text-[13px]">
                    <span className="font-mono text-secondary truncate">{row.team_id}</span>
                    <span className="font-mono tabular text-primary">{formatInr(row.spend_inr, 5)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
