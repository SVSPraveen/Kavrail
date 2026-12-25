'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { EmptyState, ErrorBanner, formatInr, PageHeader, StatusBadge } from '@/components/ui';

interface TraceRow {
  event_id: string;
  trace_id: string;
  parent_trace_id: string | null;
  team_id: string;
  provider: string;
  resolved_model: string;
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

export default function TracesPage() {
  const [traces, setTraces] = useState<TraceRow[]>([]);
  const [selected, setSelected] = useState<TraceRow | null>(null);
  const [waterfall, setWaterfall] = useState<TraceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const r = await fetch('/api/traces?limit=100');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = (await r.json()) as { traces: TraceRow[] };
      setTraces(d.traces ?? []);
      setError(null);
    } catch {
      setError('Unable to load traces from /api/traces');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function openDrawer(t: TraceRow) {
    setSelected(t);
    setWaterfall([t]);
    try {
      const rootId = t.parent_trace_id ?? t.trace_id;
      const r = await fetch(`/api/traces/${encodeURIComponent(rootId)}`);
      if (r.ok) {
        const d = (await r.json()) as { spans: TraceRow[] };
        if (d.spans?.length) setWaterfall(d.spans);
      }
    } catch {
      // fallback to selected span only
    }
  }

  const maxSpanMs = Math.max(1, ...waterfall.map((s) => s.total_latency_ms));

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <PageHeader
        title="Traces"
        subtitle="Async Redis Streams trace table with proportional span waterfalls and JSON inspector"
        action={
          <button
            type="button"
            onClick={() => { setLoading(true); void refresh(); }}
            className="min-h-[36px] rounded-[8px] border border-border-default px-3 py-1.5 text-[13px] text-secondary hover:text-primary transition-colors"
          >
            Refresh
          </button>
        }
      />
      {error ? <ErrorBanner message={error} /> : null}

      {loading ? (
        <p className="text-[13px] text-muted">Loading traces...</p>
      ) : error && traces.length === 0 ? null : traces.length === 0 ? (
        <EmptyState title="No traces yet" description="Requests routed through Kavrail appear asynchronously via the worker consumer" />
      ) : (
        <div className="overflow-x-auto rounded-[12px] border border-border-subtle bg-surface">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-inset text-muted border-b border-border-subtle">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Provider</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Model</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Overhead</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Total</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Cost</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Flags</th>
              </tr>
            </thead>
            <tbody>
              {traces.map((t) => {
                const isSelected = selected?.event_id === t.event_id;
                return (
                  <tr
                    key={t.event_id}
                    onClick={() => void openDrawer(t)}
                    tabIndex={0}
                    aria-selected={isSelected}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openDrawer(t); } }}
                    className={`cursor-pointer border-b border-border-subtle transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
                      isSelected ? 'bg-accent-soft' : 'hover:bg-elevated'
                    }`}
                  >
                    <td className="px-4 py-2.5 font-mono text-primary">{t.provider}</td>
                    <td className="px-4 py-2.5 font-mono text-secondary truncate max-w-[200px]">{t.resolved_model}</td>
                    <td className="px-4 py-2.5 font-mono tabular text-secondary">{t.status_code}</td>
                    <td className="px-4 py-2.5 font-mono tabular text-right text-status-info">{t.gateway_overhead_ms.toFixed(1)} ms</td>
                    <td className="px-4 py-2.5 font-mono tabular text-right text-secondary">{t.total_latency_ms.toFixed(0)} ms</td>
                    <td className="px-4 py-2.5 font-mono tabular text-right text-primary">{formatInr(t.cost_micro_inr / 1_000_000, 6)}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {t.status_code >= 400 ? <StatusBadge label={t.error_code ?? 'error'} tone="err" /> : null}
                        {t.cache_hit ? <StatusBadge label="cache:hit" tone="ok" /> : null}
                        {t.chaos_injected ? <StatusBadge label="chaos" tone="warn" /> : null}
                        {t.pii_redacted_count > 0 ? <StatusBadge label={`pii:${t.pii_redacted_count}`} tone="info" /> : null}
                        {t.is_shadow ? <StatusBadge label="shadow" tone="neutral" /> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <AnimatePresence>
        {selected ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] flex justify-end bg-canvas/65"
            onClick={() => setSelected(null)}
          >
            <motion.aside
              role="dialog"
              aria-label="Trace waterfall and JSON detail"
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="h-full w-full max-w-[520px] overflow-y-auto border-l border-border-default bg-surface p-6"
            >
              <div className="mb-5 flex items-center justify-between border-b border-border-subtle pb-3">
                <div>
                  <h2 className="text-[16px] font-medium text-primary">Trace waterfall</h2>
                  <p className="font-mono text-[11px] text-muted">{selected.trace_id}</p>
                </div>
                <button
                  type="button"
                  aria-label="Close drawer"
                  onClick={() => setSelected(null)}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-[8px] border border-border-subtle text-secondary hover:text-primary"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>

              <div className="mb-6 space-y-3">
                {waterfall.map((s) => {
                  const totalPct = Math.max(4, (s.total_latency_ms / maxSpanMs) * 100);
                  const overheadPct = Math.min(totalPct, Math.max(1.5, (s.gateway_overhead_ms / maxSpanMs) * 100));
                  return (
                    <div key={s.event_id} className="rounded-[8px] bg-inset p-3">
                      <div className="mb-1.5 flex items-center justify-between text-[12px]">
                        <span className="font-mono text-primary">{s.provider} · {s.resolved_model}</span>
                        <span className="font-mono tabular text-muted">{s.total_latency_ms.toFixed(1)} ms</span>
                      </div>
                      <div className="relative h-2.5 w-full rounded-[4px] bg-surface overflow-hidden">
                        <motion.div
                          initial={{ scaleX: 0 }}
                          animate={{ scaleX: 1 }}
                          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                          style={{ width: `${totalPct}%`, transformOrigin: 'left' }}
                          className="h-full rounded-[4px] bg-[var(--chart-1)]/75"
                        />
                        <motion.div
                          initial={{ scaleX: 0 }}
                          animate={{ scaleX: 1 }}
                          transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                          style={{ width: `${overheadPct}%`, transformOrigin: 'left' }}
                          className="absolute inset-y-0 left-0 rounded-[4px] bg-[var(--chart-3)]"
                        />
                      </div>
                      <div className="mt-1.5 flex gap-3 font-mono text-[11px] text-muted">
                        <span>overhead: {s.gateway_overhead_ms.toFixed(2)} ms</span>
                        <span>in/out: {s.prompt_tokens}/{s.completion_tokens}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <h3 className="text-[13px] font-medium text-primary mb-2">Raw trace event</h3>
              <pre className="whitespace-pre-wrap break-all rounded-[8px] border border-border-subtle bg-inset p-3 font-mono text-[11px] text-secondary">
                {JSON.stringify(selected, null, 2)}
              </pre>
            </motion.aside>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}
