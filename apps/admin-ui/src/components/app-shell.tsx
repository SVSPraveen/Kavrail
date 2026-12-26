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

const NAV_GROUPS = [
  {
    label: 'Runtime',
    items: [
      { href: '/', label: 'Overview', icon: LayoutDashboard },
      { href: '/traces', label: 'Traces', icon: Activity },
      { href: '/shadow', label: 'Shadow traffic', icon: GitBranch },
    ],
  },
  {
    label: 'Policy',
    items: [
      { href: '/teams', label: 'Teams & keys', icon: KeyRound },
      { href: '/guardrails', label: 'Guardrails lab', icon: ShieldCheck },
    ],
  },
  {
    label: 'Verify',
    items: [
      { href: '/prompts', label: 'Prompts & evals', icon: FlaskConical },
      { href: '/agent', label: 'Refund agent', icon: Bot },
    ],
  },
];

function KavrailMark() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="1" y="1" width="18" height="18" rx="4" fill="var(--bg-inset)" stroke="var(--border-default)" strokeWidth="1" />
      <line x1="6" y1="4.5" x2="6" y2="15.5" stroke="var(--text-primary)" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="6" y1="10" x2="13.5" y2="5.5" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="6" y1="10" x2="13.5" y2="14.5" stroke="var(--text-secondary)" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="6" cy="10" r="1.6" fill="var(--accent)" />
    </svg>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const activeLabel =
    NAV_GROUPS.flatMap((g) => g.items).find((i) => i.href === pathname)?.label ?? 'Kavrail';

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
          <Link href="/" className="flex items-center gap-2 text-primary font-medium text-[15px] tracking-[-0.01em]">
            <KavrailMark />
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
          className="mb-4 flex h-[34px] w-full items-center justify-between rounded-[8px] border border-border-subtle bg-inset px-2.5 text-[12px] text-muted hover:border-border-default hover:text-secondary transition-colors"
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            <span>Jump to</span>
          </span>
          <kbd className="rounded-[4px] border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[10px] text-secondary">
            Ctrl+K
          </kbd>
        </button>

        <nav aria-label="Primary navigation" className="space-y-5">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <div className="mb-2 px-2.5 text-[11px] font-medium text-muted">
                {group.label}
              </div>
              <div className="space-y-0.5">
                {group.items.map(({ href, label, icon: Icon }) => {
                  const active = pathname === href;
                  return (
                    <Link
                      key={href}
                      href={href}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setMobileOpen(false)}
                      className={`relative flex h-[34px] items-center gap-2.5 rounded-[8px] px-2.5 text-[13px] transition-colors ${
                        active ? 'text-primary font-medium' : 'text-secondary hover:bg-elevated hover:text-primary'
                      }`}
                    >
                      {active ? (
                        <motion.span
                          layoutId="nav-active"
                          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute inset-0 rounded-[8px] border border-border-subtle bg-accent-soft"
                          aria-hidden="true"
                        />
                      ) : null}
                      {active ? (
                        <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-accent z-10" aria-hidden="true" />
                      ) : null}
                      <Icon
                        className={`relative z-10 h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-muted'}`}
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span className="relative z-10 truncate">{label}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      <div className="border-t border-border-subtle pt-4 px-2 space-y-1 text-[11px] text-muted">
        <div className="font-mono text-secondary">Apache-2.0 · :8000</div>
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
                <KavrailMark />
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

            <div className="hidden lg:flex sticky top-0 z-30 h-11 items-center justify-between border-b border-border-subtle bg-canvas/95 px-8 text-[12px]">
              <div className="flex items-center gap-2 font-mono text-muted">
                <span className="text-secondary">kavrail</span>
                <span>/</span>
                <span className="text-primary">{activeLabel.toLowerCase()}</span>
              </div>
              <div className="flex items-center gap-4 font-mono text-[11px] text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                  origin :8000
                </span>
                <span>compat: tomato</span>
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  className="rounded-[4px] border border-border-subtle bg-surface px-1.5 py-0.5 text-secondary hover:text-primary transition-colors"
                >
                  Ctrl+K
                </button>
              </div>
            </div>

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
