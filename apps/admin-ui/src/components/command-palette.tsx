'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  Bot,
  Copy,
  FlaskConical,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  Play,
  Search,
  ShieldCheck,
} from 'lucide-react';

interface PaletteAction {
  id: string;
  label: string;
  hint: string;
  icon: typeof LayoutDashboard;
  run: () => void | Promise<void>;
}

export function CommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const actions = useMemo<PaletteAction[]>(
    () => [
      { id: 'overview', label: 'Overview & live topology', hint: '/', icon: LayoutDashboard, run: () => router.push('/') },
      { id: 'traces', label: 'Traces & span waterfall', hint: '/traces', icon: Activity, run: () => router.push('/traces') },
      { id: 'teams', label: 'Teams, budgets & API keys', hint: '/teams', icon: KeyRound, run: () => router.push('/teams') },
      { id: 'prompts', label: 'Prompts & eval matrix', hint: '/prompts', icon: FlaskConical, run: () => router.push('/prompts') },
      { id: 'shadow', label: 'Shadow traffic comparison', hint: '/shadow', icon: GitBranch, run: () => router.push('/shadow') },
      { id: 'guardrails', label: 'Guardrails redaction lab', hint: '/guardrails', icon: ShieldCheck, run: () => router.push('/guardrails') },
      { id: 'agent', label: 'Refund agent sandbox', hint: '/agent', icon: Bot, run: () => router.push('/agent') },
      {
        id: 'burst',
        label: 'Replay live demo burst',
        hint: 'POST /api/demo/burst',
        icon: Play,
        run: async () => {
          await fetch('/api/demo/burst', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chaos_provider: 'nvidia' }),
          }).catch(() => {});
          router.push('/');
        },
      },
      {
        id: 'copy-url',
        label: 'Copy gateway base URL',
        hint: 'http://localhost:8000/v1',
        icon: Copy,
        run: async () => {
          const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8000';
          await navigator.clipboard?.writeText(`${origin}/v1`).catch(() => {});
        },
      },
    ],
    [router],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => a.label.toLowerCase().includes(q) || a.hint.toLowerCase().includes(q));
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-[70] flex items-start justify-center bg-canvas/75 px-4 pt-[14vh]"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[540px] overflow-hidden rounded-[12px] border border-border-default bg-surface"
          >
            <div className="flex items-center gap-2.5 border-b border-border-subtle px-4 py-3">
              <Search className="h-4 w-4 text-muted shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') onClose();
                  else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter' && filtered[activeIdx]) {
                    e.preventDefault();
                    void filtered[activeIdx]!.run();
                    onClose();
                  }
                }}
                placeholder="Jump to view or trigger action"
                className="w-full bg-transparent text-[14px] text-primary placeholder:text-muted focus:outline-none"
              />
              <kbd className="rounded-[4px] border border-border-default bg-inset px-1.5 py-0.5 font-mono text-[11px] text-muted">
                esc
              </kbd>
            </div>

            <div className="max-h-[340px] overflow-y-auto p-2">
              {filtered.length === 0 ? (
                <p className="px-3 py-6 text-center text-[13px] text-muted">No matching commands</p>
              ) : (
                filtered.map((a, idx) => {
                  const Icon = a.icon;
                  const active = idx === activeIdx;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => {
                        void a.run();
                        onClose();
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-3 py-2.5 text-left text-[13px] transition-colors ${
                        active ? 'bg-accent-soft text-primary' : 'text-secondary hover:bg-elevated'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-muted'}`} strokeWidth={1.5} />
                        <span className="truncate">{a.label}</span>
                      </span>
                      <span className="font-mono text-[11px] text-muted shrink-0">{a.hint}</span>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
