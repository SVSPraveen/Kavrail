'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { EmptyState, ErrorBanner, formatInrBudget, PageHeader, StatusBadge } from '@/components/ui';

interface OrderRow {
  order_id: string;
  customer_name: string;
  restaurant: string;
  items: string;
  amount_inr?: number;
  amount_micro_inr?: number;
  status: string;
  refund_ref: string | null;
}

export default function AgentPage() {
  const [message, setMessage] = useState('Please refund my order ORD-1001');
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [cloudOnly, setCloudOnly] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ verdict?: string; reply?: string; trace_id?: string; refund_ref?: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadOrders() {
    try {
      const r = await fetch('/api/agent/orders');
      if (r.status === 503) {
        setCloudOnly(true);
        setOrdersError(null);
        return;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = (await r.json()) as { orders?: OrderRow[] };
      setOrders(d.orders ?? []);
      setCloudOnly(false);
      setOrdersError(null);
    } catch {
      setOrdersError('Orders endpoint unreachable — start Docker Compose or set REFUND_AGENT_URL.');
    }
  }

  useEffect(() => {
    void loadOrders();
  }, []);

  async function runAgent(e: React.FormEvent) {
    e.preventDefault();
    setRunning(true);
    setResult(null);
    setError(null);
    try {
      const res = await fetch('/api/agent/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      if (!res.ok) {
        if (res.status === 503) {
          setCloudOnly(true);
          return;
        }
        setError(`Agent endpoint returned HTTP ${res.status}`);
        return;
      }
      setResult((await res.json()) as { verdict?: string; reply?: string; trace_id?: string; refund_ref?: string | null });
      void loadOrders();
    } catch {
      setError('Refund agent offline — start Docker Compose to execute live subgraph runs');
    } finally {
      setRunning(false);
    }
  }

  const tone =
    result?.verdict === 'approved'
      ? 'ok'
      : result?.verdict === 'escalated'
        ? 'warn'
        : result?.verdict === 'status'
          ? 'info'
          : result?.verdict === 'blocked' || result?.verdict === 'rejected'
            ? 'err'
            : 'neutral';

  return (
    <div>
      <PageHeader title="Refund agent" subtitle="LangGraph supervisor routing intake, policy, and resolution subgraphs strictly through Kavrail" />
      {error ? <ErrorBanner message={error} /> : null}
      {cloudOnly ? (
        <div className="mb-4 rounded-[8px] border border-border-default bg-surface p-4 text-[13px] text-secondary space-y-2">
          <div className="font-medium text-primary">Single-service cloud profile active</div>
          <p>
            The Python/LangGraph refund-resolution agent runs separately from the 512 MB Node backend on Render Free
            (set <span className="font-mono text-primary">REFUND_AGENT_URL</span> to attach it in the cloud). Run it live
            locally against the exact 6 seeded orders (<span className="font-mono text-primary">ORD-1001..ORD-1006</span>):
          </p>
          <pre className="overflow-x-auto rounded-[8px] border border-border-subtle bg-inset px-3 py-2 font-mono text-[12px] text-primary">
            docker compose --profile test up -d --build
          </pre>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-4">
          <form onSubmit={runAgent} className="rounded-[8px] border border-border-subtle bg-surface p-5">
            <label htmlFor="agent-msg" className="block text-[13px] font-medium text-primary mb-2">Customer request</label>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                id="agent-msg"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="flex-1 rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[14px] text-primary"
              />
              <button
                type="submit"
                disabled={running}
                className="min-h-[40px] rounded-[8px] bg-[var(--btn-primary-bg)] px-4 py-2 text-[13px] font-medium text-[var(--btn-primary-ink)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-60 transition-colors"
              >
                {running ? 'Running...' : 'Run refund check'}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {[
                { label: 'Eligible refund', text: 'Please refund my order ORD-1001' },
                { label: 'Status check (no refund)', text: 'What is the status of ORD-1006?' },
                { label: '>₹2,000 escalate', text: 'Please refund ORD-1002' },
                { label: 'Expired window', text: 'Refund ORD-1003 please' },
              ].map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => setMessage(s.text)}
                  className="rounded-[6px] border border-border-subtle bg-inset px-2.5 py-1 text-[11px] font-mono text-secondary hover:border-border-default hover:text-primary transition-colors"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </form>

          {result ? (
            <div className="rounded-[8px] border border-border-subtle bg-surface p-5 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge label={`verdict:${result.verdict ?? 'unknown'}`} tone={tone} />
                {result.refund_ref ? <StatusBadge label={result.refund_ref} tone="info" /> : null}
              </div>
              <p className="text-[14px] text-primary">{result.reply}</p>
              {result.trace_id ? (
                <Link
                  href={`/traces?trace_id=${encodeURIComponent(result.trace_id)}`}
                  className="inline-block font-mono text-[12px] text-accent hover:underline"
                >
                  Inspect trace {result.trace_id}
                </Link>
              ) : null}
            </div>
          ) : (
            <EmptyState
              title="Ready to run"
              description="Choose a seeded order on the right or submit a customer request above to inspect the live decision and gateway trace"
            />
          )}
        </div>

        <div className="rounded-[8px] border border-border-subtle bg-surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[14px] font-medium text-primary">Mock orders database</h2>
            <span className="font-mono text-[11px] text-muted">{orders.length} rows</span>
          </div>
          {cloudOnly ? (
            <p className="text-[12px] text-muted">
              Seeded in Postgres (<span className="font-mono">001_init.sql</span>): <span className="font-mono">ORD-1001</span> eligible,{' '}
              <span className="font-mono">ORD-1002</span> &gt;₹2,000 escalation, <span className="font-mono">ORD-1003</span> expired,{' '}
              <span className="font-mono">ORD-1004</span> refunded, <span className="font-mono">ORD-1005</span> undelivered,{' '}
              <span className="font-mono">ORD-1006</span> delivered.
            </p>
          ) : ordersError ? (
            <p className="text-[12px] text-muted">{ordersError}</p>
          ) : orders.length === 0 ? (
            <p className="text-[12px] text-muted">Loading orders...</p>
          ) : (
            <ul className="divide-y divide-border-subtle">
              {orders.map((o) => {
                const amountInr =
                  typeof o.amount_inr === 'number' ? o.amount_inr : (o.amount_micro_inr ?? 0) / 1_000_000;
                return (
                <li key={o.order_id}>
                  <button
                    type="button"
                    onClick={() => setMessage(`Please refund my order ${o.order_id}`)}
                    className="w-full py-2.5 text-left hover:bg-elevated rounded-[6px] px-2 -mx-2 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[12px] text-primary">{o.order_id}</span>
                      <StatusBadge
                        label={o.status}
                        tone={o.status === 'delivered' ? 'ok' : o.status === 'refunded' ? 'info' : o.status === 'expired' ? 'err' : 'warn'}
                      />
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-muted">
                      <span className="truncate">{o.restaurant}</span>
                      <span className="font-mono tabular text-secondary">{formatInrBudget(amountInr)}</span>
                    </div>
                    {o.refund_ref ? (
                      <div className="mt-0.5 font-mono text-[10px] text-status-info">{o.refund_ref}</div>
                    ) : null}
                  </button>
                </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
