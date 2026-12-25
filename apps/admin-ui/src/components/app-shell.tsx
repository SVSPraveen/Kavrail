'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LazyMotion, MotionConfig, domAnimation, motion } from 'framer-motion';
import {
  Activity,
  Bot,
  FlaskConical,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  Menu,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { CommandPalette } from '@/components/command-palette';

const NAV_ITEMS = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/traces', label: 'Traces', icon: Activity },
  { href: '/teams', label: 'Teams & keys', icon: KeyRound },
  { href: '/prompts', label: 'Prompts & evals', icon: FlaskConical },
  { href: '/shadow', label: 'Shadow traffic', icon: GitBranch },
  { href: '/guardrails', label: 'Guardrails lab', icon: ShieldCheck },
  { href: '/agent', label: 'Refund agent', icon: Bot },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape' && mobileOpen) {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  const navContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div>
        <div className="mb-4 flex items-center justify-between px-2">
          <Link href="/" className="flex items-center gap-2 text-primary font-medium text-[15px]">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-[4px] border border-border-default bg-inset font-mono text-[11px] text-accent" aria-hidden="true">
              N
            </span>
            <span>Kavrail</span>
          </Link>
          <button
            type="button"
            className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center text-muted hover:text-primary"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            setMobileOpen(false);
            setPaletteOpen(true);
          }}
          className="mb-4 flex h-[36px] w-full items-center justify-between rounded-[8px] border border-border-subtle bg-inset px-2.5 text-[12px] text-muted hover:border-border-default hover:text-secondary transition-colors"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            <span>Quick jump</span>
          </span>
          <kbd className="rounded-[4px] border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[10px]">
            Ctrl+K
          </kbd>
        </button>

        <nav aria-label="Primary navigation" className="space-y-1">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? 'page' : undefined}
                onClick={() => setMobileOpen(false)}
                className={`relative flex h-[36px] min-h-[36px] items-center gap-2.5 rounded-lg px-2.5 text-[14px] transition-colors ${
                  active ? 'text-primary font-medium' : 'text-secondary hover:bg-elevated hover:text-primary'
                }`}
              >
                {active ? (
                  <motion.span
                    layoutId="nav-active"
                    transition={{ type: 'spring', stiffness: 360, damping: 32 }}
                    className="absolute inset-0 rounded-lg bg-accent-soft border border-border-subtle"
                    aria-hidden="true"
                  />
                ) : null}
                <Icon
                  className={`relative z-10 h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-muted'}`}
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="relative z-10">{label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-border-subtle pt-4 px-2 space-y-1 text-[12px] text-muted">
        <div className="font-mono">Kavrail · Apache-2.0</div>
        <a
          href="https://github.com/SVSPraveen/Kavrail"
          target="_blank"
          rel="noreferrer"
          className="block hover:text-primary transition-colors"
        >
          SVSPraveen/Kavrail
        </a>
      </div>
    </div>
  );

  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation}>
        <div className="min-h-screen flex bg-canvas text-primary">
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-[8px] focus:bg-accent focus:px-3 focus:py-2 focus:text-[13px] focus:font-medium focus:text-accent-ink"
          >
            Skip to content
          </a>

          <aside className="hidden lg:block w-[240px] shrink-0 border-r border-border-subtle bg-surface sticky top-0 h-screen">
            {navContent}
          </aside>

          {mobileOpen && (
            <div role="dialog" aria-modal="true" aria-label="Navigation menu" className="fixed inset-0 z-50 lg:hidden flex">
              <div className="w-[240px] bg-surface border-r border-border-default h-full">
                {navContent}
              </div>
              <button
                type="button"
                className="flex-1 bg-canvas/70"
                aria-label="Close overlay"
                onClick={() => setMobileOpen(false)}
              />
            </div>
          )}

          <div className="flex-1 min-w-0 flex flex-col">
            <header className="lg:hidden sticky top-0 z-40 flex h-14 items-center justify-between border-b border-border-subtle bg-surface px-4">
              <Link href="/" className="flex items-center gap-2 font-medium text-[15px]">
                <span className="inline-flex h-5 w-5 items-center justify-center rounded-[4px] border border-border-default bg-inset font-mono text-[11px] text-accent" aria-hidden="true">
                  N
                </span>
                <span>Kavrail</span>
              </Link>
              <button
                type="button"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-secondary"
                aria-label="Open navigation"
                onClick={() => setMobileOpen(true)}
              >
                <Menu className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </header>

            <main id="main" className="flex-1 w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
              {children}
            </main>
          </div>
          <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
        </div>
      </LazyMotion>
    </MotionConfig>
  );
}
