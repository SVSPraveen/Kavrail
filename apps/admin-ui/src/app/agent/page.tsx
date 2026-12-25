'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ErrorBanner, PageHeader, StatusBadge } from '@/components/ui';

export default function AgentPage() {
  const [message, setMessage] = useState('Please refund my order ORD-1001');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ verdict?: string; reply?: string; trace_id?: string; refund_ref?: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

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
        setError(`Agent endpoint returned HTTP ${res.status} — ensure refund-agent is running behind Caddy (/api/agent/*)`);
        return;
      }
      setResult((await res.json()) as { verdict?: string; reply?: string; trace_id?: string; refund_ref?: string | null });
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
        : result?.verdict === 'blocked' || result?.verdict === 'rejected'
          ? 'err'
          : 'neutral';

  return (
    <div>
      <PageHeader title="Refund agent" subtitle="Reference LangGraph supervisor wiring intake, order_policy, and resolution subgraphs through Kavrail only" />
      {error ? <ErrorBanner message={error} /> : null}
      <form onSubmit={runAgent} className="rounded-[12px] border border-border-subtle bg-surface p-5 mb-4">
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
            className="min-h-[40px] rounded-[8px] bg-accent px-4 py-2 text-[14px] font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60 transition-colors"
          >
            {running ? 'Running...' : 'Run refund check'}
          </button>
        </div>
        <p className="mt-3 text-[12px] text-muted font-mono">
          Seeded scenarios: ORD-1001 eligible · ORD-1002 &gt;₹2,000 escalate · ORD-1003 expired · ORD-1004 already refunded · ORD-1005 undelivered
        </p>
      </form>

      {result ? (
        <div className="rounded-[12px] border border-border-subtle bg-surface p-5 space-y-2">
          <div className="flex items-center gap-2">
            <StatusBadge label={`verdict:${result.verdict ?? 'unknown'}`} tone={tone} />
            {result.refund_ref ? <StatusBadge label={result.refund_ref} tone="info" /> : null}
          </div>
          <p className="text-[14px] text-primary">{result.reply}</p>
          {result.trace_id ? (
            <Link href="/traces" className="inline-block text-[13px] text-accent hover:underline">
              Inspect trace {result.trace_id}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
