'use client';

import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';

export function formatInr(amount: number, maxDigits = 2): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: maxDigits,
  }).format(Number.isFinite(amount) ? amount : 0);
}

export function formatInrBudget(amount: number): string {
  return formatInr(amount, 2);
}

export function formatInrMicro(micro: number | string): string {
  const inr = Number(micro) / 1_000_000;
  return formatInr(Number.isFinite(inr) ? inr : 0, 5);
}

export function formatTokens(count: number | string): string {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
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
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-border-subtle pb-4">
      <div>
        <h1 className="text-[20px] font-medium leading-[1.2] tracking-[-0.025em] text-primary">
          {title}
        </h1>
        <p className="mt-1 text-[13px] text-muted">{subtitle}</p>
      </div>
      {action ? <div className="flex items-center gap-2 shrink-0">{action}</div> : null}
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
    <div className="rounded-[8px] border border-border-subtle bg-surface p-4">
      <div className="text-[12px] text-muted">{label}</div>
      <div className="mt-1.5 font-mono text-[22px] font-medium leading-none tabular tracking-[-0.02em] text-primary">
        {value}
      </div>
      <div className="mt-1.5 text-[11px] text-secondary">{comparison}</div>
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
    <span className={`inline-flex items-center gap-1.5 rounded-[4px] border border-border-subtle px-1.5 py-0.5 font-mono text-[11px] leading-[1.3] ${styles}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function BudgetMeter({
  used,
  limit,
  label,
}: {
  used: number;
  limit: number | null;
  label?: string;
}) {
  if (limit === null) {
    return (
      <div className="text-[11px] font-mono text-muted">
        {label ? `${label} · ` : ''}Unlimited
      </div>
    );
  }
  if (limit === 0) {
    return <StatusBadge label={label ? `${label}: blocked (0)` : 'blocked (0)'} tone="err" />;
  }
  const pct = Math.max(0, Math.min(100, (used / limit) * 100));
  const barColor =
    pct >= 95 ? 'var(--status-err)' : pct >= 75 ? 'var(--status-warn)' : 'var(--accent)';
  return (
    <div className="w-full min-w-[96px]">
      {label ? (
        <div className="mb-1 flex items-center justify-between text-[11px] font-mono text-muted">
          <span>{label}</span>
          <span className="tabular">{pct.toFixed(0)}%</span>
        </div>
      ) : null}
      <div className="h-1.5 w-full overflow-hidden rounded-[4px] bg-inset">
        <div
          className="h-full rounded-[4px] transition-[width] duration-200"
          style={{ width: `${Math.max(pct > 0 ? 2 : 0, pct)}%`, backgroundColor: barColor }}
        />
      </div>
    </div>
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
    <div className="rounded-[8px] border border-border-subtle bg-inset p-6 text-center">
      <h2 className="text-[13px] font-medium text-primary">{title}</h2>
      <p className="mt-1 text-[12px] text-muted">{description}</p>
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

export function Drawer({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-[60] flex justify-end bg-canvas/70"
          onClick={onClose}
        >
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="h-full w-full max-w-[540px] overflow-y-auto border-l border-border-default bg-surface p-6"
          >
            <div className="mb-5 flex items-center justify-between border-b border-border-subtle pb-3">
              <div className="min-w-0 pr-3">
                <h2 className="text-[15px] font-medium text-primary truncate">{title}</h2>
                {subtitle ? <p className="mt-0.5 font-mono text-[11px] text-muted truncate">{subtitle}</p> : null}
              </div>
              <button
                type="button"
                aria-label="Close drawer"
                onClick={onClose}
                className="min-h-[36px] min-w-[36px] shrink-0 flex items-center justify-center rounded-[8px] border border-border-subtle text-secondary hover:bg-elevated hover:text-primary transition-colors"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>
            {children}
          </motion.aside>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
