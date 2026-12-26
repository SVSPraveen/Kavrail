'use client';

import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Copy, Check } from 'lucide-react';
import { Drawer, EmptyState, ErrorBanner, formatInrMicro, formatTokens, PageHeader, StatusBadge } from '@/components/ui';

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
  const [providerFilter, setProviderFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [includeShadow, setIncludeShadow] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const r = await fetch('/api/traces?limit=150');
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
    const params = new URLSearchParams(window.location.search);
    const tid = params.get('trace_id');
    if (tid) setQuery(tid);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return traces.filter((t) => {
      if (!includeShadow && t.is_shadow) return false;
      if (providerFilter && t.provider !== providerFilter) return false;
      if (statusFilter === 'ok' && t.status_code >= 400) return false;
      if (statusFilter === 'err' && t.status_code < 400) return false;
      if (statusFilter === 'cache' && !t.cache_hit) return false;
      if (q && !t.trace_id.toLowerCase().includes(q) && !t.team_id.toLowerCase().includes(q) && !t.resolved_model.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [traces, providerFilter, statusFilter, query, includeShadow]);

  const providers = useMemo(
    () => Array.from(new Set(traces.map((t) => t.provider))).sort(),
    [traces],
  );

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
      // keep single span
    }
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 1500);
    } catch {
      // ignore unavailable clipboard
    }
  }

  const maxSpanMs = Math.max(1, ...waterfall.map((s) => s.total_latency_ms));

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <PageHeader
        title="Traces"
        subtitle="Async Redis Streams trace ledger with proportional span waterfalls and raw event JSON"
        action={
          <button
            type="button"
            onClick={() => { setLoading(true); void refresh(); }}
            className="min-h-[34px] rounded-[8px] border border-border-default px-3 py-1.5 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors"
          >
            Refresh
          </button>
        }
      />
      {error ? <ErrorBanner message={error} /> : null}

      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-[12px] border border-border-subtle bg-surface p-3">
        <input
          aria-label="Filter by trace ID, team ID, or model"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search trace ID, team, model"
          className="min-w-[220px] flex-1 rounded-[8px] border border-border-default bg-inset px-3 py-1.5 text-[13px] text-primary"
        />
        <select
          aria-label="Filter by provider"
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
          className="rounded-[8px] border border-border-default bg-inset px-2.5 py-1.5 font-mono text-[12px] text-primary"
        >
          <option value="">All providers</option>
          {providers.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-[8px] border border-border-default bg-inset px-2.5 py-1.5 font-mono text-[12px] text-primary"
        >
          <option value="all">All status</option>
          <option value="ok">2xx OK</option>
          <option value="err">4xx/5xx Errors</option>
          <option value="cache">Cache hit</option>
        </select>
        <label className="inline-flex items-center gap-1.5 px-2 text-[12px] text-secondary cursor-pointer">
          <input
            type="checkbox"
            checked={includeShadow}
            onChange={(e) => setIncludeShadow(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          <span>Shadow</span>
        </label>
        <span className="ml-auto font-mono text-[11px] text-muted tabular">
          {filtered.length}/{traces.length}
        </span>
      </div>

      {loading ? (
        <p className="text-[13px] text-muted">Loading traces...</p>
      ) : error && traces.length === 0 ? null : filtered.length === 0 ? (
        <EmptyState title="No matching traces" description="Clear filters or send requests through /v1/chat/completions" />
      ) : (
        <div className="overflow-x-auto rounded-[12px] border border-border-subtle bg-surface">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-inset text-muted border-b border-border-subtle">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Time</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Provider / Model</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Tokens</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Overhead</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Total</th>
                <th scope="col" className="px-4 py-2.5 font-medium text-right">Cost</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Flags</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((t) => {
                const isSelected = selected?.event_id === t.event_id;
                const timeStr = new Date(t.created_at).toLocaleTimeString('en-IN', { hour12: false });
                return (
                  <tr
                    key={t.event_id}
                    onClick={() => void openDrawer(t)}
                    tabIndex={0}
                    aria-selected={isSelected}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openDrawer(t); } }}
                    className={`cursor-pointer border-b border-border-subtle transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
                      isSelected ? 'bg-accent-soft border-l-2 border-l-accent' : 'hover:bg-elevated'
                    }`}
                  >
                    <td className="px-4 py-2.5 font-mono text-[11px] tabular text-muted whitespace-nowrap">{timeStr}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-mono text-primary">{t.provider}</div>
                      <div className="font-mono text-[11px] text-muted truncate max-w-[200px]">{t.resolved_model}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular text-secondary">{t.status_code}</td>
                    <td className="px-4 py-2.5 font-mono tabular text-right text-secondary whitespace-nowrap">
                      {formatTokens(t.prompt_tokens)}/{formatTokens(t.completion_tokens)}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular text-right text-status-info whitespace-nowrap">{t.gateway_overhead_ms.toFixed(1)} ms</td>
                    <td className="px-4 py-2.5 font-mono tabular text-right text-secondary whitespace-nowrap">{t.total_latency_ms.toFixed(0)} ms</td>
                    <td className="px-4 py-2.5 font-mono tabular text-right text-primary whitespace-nowrap">{formatInrMicro(t.cost_micro_inr)}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {t.status_code >= 400 ? <StatusBadge label={t.error_code ?? 'error'} tone="err" /> : null}
                        {t.cache_hit ? <StatusBadge label="cache:hit" tone="ok" /> : null}
                        {t.chaos_injected ? <StatusBadge label="chaos" tone="warn" /> : null}
                        {t.fallback_chain.length > 1 ? <StatusBadge label={`fb:${t.fallback_chain.length}`} tone="warn" /> : null}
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

      <Drawer
        open={Boolean(selected)}
        title="Trace waterfall"
        subtitle={selected?.trace_id}
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <div>
            <div className="mb-4 flex gap-2">
              <button
                type="button"
                onClick={() => void copyText('id', selected.trace_id)}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[8px] border border-border-default px-2.5 py-1 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors"
              >
                {copiedId === 'id' ? <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />}
                <span>{copiedId === 'id' ? 'Copied ID' : 'Copy trace ID'}</span>
              </button>
              <button
                type="button"
                onClick={() => void copyText('json', JSON.stringify(selected, null, 2))}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[8px] border border-border-default px-2.5 py-1 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors"
              >
                {copiedId === 'json' ? <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />}
                <span>{copiedId === 'json' ? 'Copied JSON' : 'Copy JSON'}</span>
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
                        transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
                        style={{ width: `${totalPct}%`, transformOrigin: 'left' }}
                        className="h-full rounded-[4px] bg-[var(--chart-1)]/75"
                      />
                      <motion.div
                        initial={{ scaleX: 0 }}
                        animate={{ scaleX: 1 }}
                        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                        style={{ width: `${overheadPct}%`, transformOrigin: 'left' }}
                        className="absolute inset-y-0 left-0 rounded-[4px] bg-[var(--chart-3)]"
                      />
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px] text-muted">
                      <span>overhead: {s.gateway_overhead_ms.toFixed(2)} ms</span>
                      <span>in/out: {s.prompt_tokens}/{s.completion_tokens}</span>
                      {s.fallback_chain.length > 0 ? <span>chain: {s.fallback_chain.join('→')}</span> : null}
                    </div>
                  </div>
                );
              })}
            </div>

            <h3 className="text-[12px] font-medium text-primary mb-2">Raw trace event</h3>
            <pre className="whitespace-pre-wrap break-all rounded-[8px] border border-border-subtle bg-inset p-3 font-mono text-[11px] text-secondary">
              {JSON.stringify(selected, null, 2)}
            </pre>
          </div>
        ) : null}
      </Drawer>
    </motion.div>
  );
}
