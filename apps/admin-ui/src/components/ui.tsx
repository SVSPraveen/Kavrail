import React from 'react';

export function formatInr(amount: number, maxDigits = 2): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: maxDigits,
  }).format(Number.isFinite(amount) ? amount : 0);
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-border-subtle pb-4">
      <div>
        <h1 className="text-[24px] font-medium leading-[1.25] tracking-[-0.02em] text-primary">
          {title}
        </h1>
        <p className="mt-1 text-[14px] text-muted">{subtitle}</p>
      </div>
      {action ? <div className="flex items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function StatCard({
  label,
  value,
  comparison,
}: {
  label: string;
  value: string;
  comparison: string;
}) {
  return (
    <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
      <div className="text-[13px] text-muted">{label}</div>
      <div className="mt-2 font-mono text-[28px] font-medium leading-none tabular text-primary">
        {value}
      </div>
      <div className="mt-2 text-[12px] text-secondary">{comparison}</div>
    </div>
  );
}

export function StatusBadge({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: 'ok' | 'warn' | 'err' | 'info' | 'neutral';
}) {
  const styles =
    tone === 'ok'
      ? 'text-status-ok bg-accent-soft'
      : tone === 'warn'
        ? 'text-status-warn bg-[var(--status-warn-soft)]'
        : tone === 'err'
          ? 'text-[var(--status-err-text)] bg-[var(--status-err-soft)]'
          : tone === 'info'
            ? 'text-status-info bg-[var(--status-info-soft)]'
            : 'text-secondary bg-elevated';
  const dot =
    tone === 'ok'
      ? 'bg-status-ok'
      : tone === 'warn'
        ? 'bg-status-warn'
        : tone === 'err'
          ? 'bg-status-err'
          : tone === 'info'
            ? 'bg-status-info'
            : 'bg-muted';
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[12px] ${styles}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-[12px] border border-border-subtle bg-surface p-8 text-center">
      <h2 className="text-[15px] font-medium text-primary">{title}</h2>
      <p className="mt-1 text-[14px] text-muted">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="mb-4 rounded-[8px] border border-border-default bg-[var(--status-err-soft)] px-4 py-3 text-[13px] text-primary"
    >
      {message}
    </div>
  );
}
