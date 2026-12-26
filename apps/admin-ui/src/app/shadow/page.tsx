'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { EmptyState, ErrorBanner, formatInrMicro, PageHeader, StatCard, StatusBadge } from '@/components/ui';

interface ShadowReport {
  shadow_requests: number;
  matched_pairs: number;
  latency_delta_ms: number;
  cost_delta_inr: number;
  shadow_error_rate: number;
  samples: Array<{
    trace_id: string;
    primary_provider: string;
    shadow_provider: string;
    shadow_model: string;
    primary_latency_ms: number;
    shadow_latency_ms: number;
    shadow_status: number;
  }>;
}

export default function ShadowPage() {
  const [report, setReport] = useState<ShadowReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/shadow/report');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setReport((await r.json()) as ShadowReport);
      setError(null);
    } catch {
      setError('Unable to load shadow comparison report');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const maxLat = Math.max(
    1,
    ...(report?.samples ?? []).flatMap((s) => [s.primary_latency_ms, s.shadow_latency_ms]),
  );

  return (
    <div>
      <PageHeader
        title="Shadow traffic"
        subtitle="Pre-redacted candidate mirroring isolated from primary response latency and spend"
        action={
          <button
            type="button"
            onClick={() => { setLoading(true); void load(); }}
            className="min-h-[34px] rounded-[8px] border border-border-default px-3 py-1.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors"
          >
            Refresh
          </button>
        }
      />
      {error ? <ErrorBanner message={error} /> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-6">
        <StatCard
          label="Shadow requests"
          value={loading || !report ? '—' : String(report.shadow_requests)}
          comparison={report ? `${report.matched_pairs} SQL-matched pairs` : 'Loading'}
        />
        <StatCard
          label="Latency delta"
          value={loading || !report ? '—' : `${report.latency_delta_ms >= 0 ? '+' : ''}${report.latency_delta_ms.toFixed(1)} ms`}
          comparison="Candidate minus primary"
        />
        <StatCard
          label="Cost delta"
          value={loading || !report ? '—' : formatInrMicro(Math.round(report.cost_delta_inr * 1_000_000))}
          comparison="Average per request"
        />
        <StatCard
          label="Shadow error rate"
          value={loading || !report ? '—' : `${(report.shadow_error_rate * 100).toFixed(1)}%`}
          comparison="Zero impact on primary"
        />
      </div>

      {loading ? (
        <p className="text-[13px] text-muted">Loading shadow report...</p>
      ) : error && !report ? null : !report || report.samples.length === 0 ? (
        <EmptyState
          title="No shadow samples yet"
          description="Enable shadow mirroring on any team to compare a candidate model safely"
          action={
            <Link
              href="/teams"
              className="inline-flex min-h-[36px] items-center rounded-[8px] bg-[var(--btn-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] transition-colors"
            >
              Configure team shadow
            </Link>
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-[8px] border border-border-subtle bg-surface">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-inset text-muted border-b border-border-subtle">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Primary</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Shadow model</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Latency comparison</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Status</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Trace</th>
              </tr>
            </thead>
            <tbody>
              {report.samples.map((s, idx) => (
                <tr key={`${s.trace_id}-${s.shadow_provider}-${idx}`} className="border-b border-border-subtle hover:bg-elevated transition-colors">
                  <td className="px-4 py-2.5 font-mono text-secondary">{s.primary_provider}</td>
                  <td className="px-4 py-2.5">
                    <div className="font-mono text-primary">{s.shadow_provider}</div>
                    <div className="font-mono text-[11px] text-muted">{s.shadow_model}</div>
                  </td>
                  <td className="px-4 py-2.5 min-w-[200px]">
                    <div className="space-y-1 font-mono text-[11px]">
                      <div className="flex items-center gap-2">
                        <span className="w-12 text-muted tabular">{s.primary_latency_ms.toFixed(0)}ms</span>
                        <div className="h-1.5 flex-1 rounded-[4px] bg-inset overflow-hidden">
                          <div className="h-full rounded-[4px] bg-[var(--chart-2)]" style={{ width: `${Math.max(2, (s.primary_latency_ms / maxLat) * 100)}%` }} />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-12 text-primary tabular">{s.shadow_latency_ms.toFixed(0)}ms</span>
                        <div className="h-1.5 flex-1 rounded-[4px] bg-inset overflow-hidden">
                          <div className="h-full rounded-[4px] bg-[var(--chart-1)]" style={{ width: `${Math.max(2, (s.shadow_latency_ms / maxLat) * 100)}%` }} />
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <StatusBadge label={String(s.shadow_status)} tone={s.shadow_status >= 400 ? 'err' : 'ok'} />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Link
                      href={`/traces?trace_id=${encodeURIComponent(s.trace_id)}`}
                      className="font-mono text-[11px] text-accent hover:underline"
                    >
                      {s.trace_id.slice(0, 8)}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
