'use client';

import { useEffect, useState } from 'react';
import { EmptyState, ErrorBanner, formatInr, PageHeader, StatCard } from '@/components/ui';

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
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/shadow/report')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((d: ShadowReport) => setReport(d))
      .catch(() => setError('Unable to load shadow comparison report'));
  }, []);

  return (
    <div>
      <PageHeader title="Shadow traffic" subtitle="Fire-and-forget pre-redacted candidate mirroring with zero primary latency impact" />
      {error ? <ErrorBanner message={error} /> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-6">
        <StatCard label="Shadow requests" value={String(report?.shadow_requests ?? 0)} comparison={`${report?.matched_pairs ?? 0} matched pairs`} />
        <StatCard label="Latency delta" value={`${report ? `${report.latency_delta_ms >= 0 ? '+' : ''}${report.latency_delta_ms.toFixed(1)}` : '0.0'} ms`} comparison="Candidate minus primary" />
        <StatCard label="Cost delta" value={formatInr(report?.cost_delta_inr ?? 0, 6)} comparison="Average per request" />
        <StatCard label="Shadow error rate" value={`${((report?.shadow_error_rate ?? 0) * 100).toFixed(1)}%`} comparison="Isolated from primary" />
      </div>

      {error && !report ? null : !report || report.samples.length === 0 ? (
        <EmptyState title="No shadow samples yet" description="Enable shadow_enabled and an allowlisted shadow_provider on a team via /api/teams/:id" />
      ) : (
        <div className="overflow-x-auto rounded-[12px] border border-border-subtle bg-surface">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-inset text-muted border-b border-border-subtle">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Primary</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Shadow</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Primary ms</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Shadow ms</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody>
              {report.samples.map((s, idx) => (
                <tr key={`${s.trace_id}-${s.shadow_provider}-${idx}`} className="border-b border-border-subtle">
                  <td className="px-4 py-2.5 font-mono text-secondary">{s.primary_provider}</td>
                  <td className="px-4 py-2.5 font-mono text-primary">{s.shadow_provider}</td>
                  <td className="px-4 py-2.5 font-mono tabular text-right text-secondary">{s.primary_latency_ms.toFixed(0)}</td>
                  <td className="px-4 py-2.5 font-mono tabular text-right text-primary">{s.shadow_latency_ms.toFixed(0)}</td>
                  <td className="px-4 py-2.5 font-mono tabular text-right text-secondary">{s.shadow_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
