'use client';

import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { PageHeader, StatusBadge } from '@/components/ui';

const PRESETS = [
  { label: 'NVIDIA key + DB URL', text: 'Use key nvapi-FAKE00000000000000000000 and postgres://admin:secret@db.internal:5432/prod' },
  { label: 'Indian PII bundle', text: 'Call Asha at +91 9876543210, email asha@example.com, PAN ABCDE1234F' },
  { label: 'JWT + Groq key', text: 'Authorization: gsk_FAKE1234567890ABCDEFGHIJ token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890' },
];

type TokenPiece = { text: string; kind?: string };

const RULE_RE = /(\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s"'<>]+|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|\b(?:nvapi-|gsk_|ghp_|AKIA|sk-(?:proj-|ant-|or-)?)[A-Za-z0-9_-]{12,}\b|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b|\b[A-Z]{5}[0-9]{4}[A-Z]\b|(?:\+91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}\b)/gi;

function classifyToken(tok: string): string {
  if (/^(?:postgres|mysql|redis|mongodb)/i.test(tok)) return 'DB_URL';
  if (/^eyJ|^(?:nvapi-|gsk_|ghp_|AKIA|sk-)/i.test(tok)) return 'SECRET';
  if (tok.includes('@')) return 'EMAIL';
  if (/^[A-Z]{5}\d{4}[A-Z]$/.test(tok)) return 'PAN';
  return 'PHONE';
}

export default function GuardrailsPage() {
  const [input, setInput] = useState(PRESETS[1]!.text);

  const parsed = useMemo(() => {
    const pieces: TokenPiece[] = [];
    const counts: Record<string, number> = {};
    let last = 0;
    RULE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RULE_RE.exec(input)) !== null) {
      if (m.index > last) pieces.push({ text: input.slice(last, m.index) });
      const kind = classifyToken(m[0]);
      counts[kind] = (counts[kind] ?? 0) + 1;
      pieces.push({ text: `[REDACTED_${kind}]`, kind });
      last = m.index + m[0].length;
    }
    if (last < input.length) pieces.push({ text: input.slice(last) });
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return { pieces, counts, total };
  }, [input]);

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <PageHeader title="Guardrails lab" subtitle="Interactive token-level redaction diff preview (subset of gateway firewall)" />
      <p className="mb-4 rounded-[8px] border border-border-subtle bg-surface px-4 py-2.5 text-[13px] text-secondary">
        Browser preview highlights API keys, JWTs, DB URLs, email, PAN, and Indian mobile numbers. Verhoeff Aadhaar, Luhn cards, nested tool_calls, and 512-char SSE overlap scrubbing execute server-side in the gateway.
      </p>

      <div className="mb-4 flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            onClick={() => setInput(p.text)}
            className="min-h-[34px] rounded-[8px] border border-border-default bg-surface px-3 py-1 text-[12px] text-secondary hover:bg-elevated hover:text-primary transition-colors"
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
          <label htmlFor="pii-input" className="block text-[13px] font-medium text-primary mb-2">
            Raw inbound payload
          </label>
          <textarea
            id="pii-input"
            rows={7}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            className="w-full rounded-[8px] border border-border-default bg-inset p-3 font-mono text-[13px] text-primary"
          />
        </div>
        <div className="rounded-[12px] border border-border-subtle bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span className="text-[13px] font-medium text-primary">Token-scrubbed outbound view</span>
            <div className="flex flex-wrap gap-1.5">
              <StatusBadge label={`pii:${parsed.total}`} tone={parsed.total > 0 ? 'info' : 'ok'} />
              {Object.entries(parsed.counts).map(([k, n]) => (
                <StatusBadge key={k} label={`${k.toLowerCase()}:${n}`} tone="neutral" />
              ))}
            </div>
          </div>
          <div
            aria-live="polite"
            className="whitespace-pre-wrap rounded-[8px] bg-inset p-3 font-mono text-[13px] leading-relaxed text-secondary min-h-[168px]"
          >
            {parsed.pieces.map((pc, i) =>
              pc.kind ? (
                <motion.span
                  key={`${i}-${pc.text}`}
                  initial={{ scale: 0.9, opacity: 0.6 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: 'spring', stiffness: 380, damping: 28 }}
                  className="mx-0.5 inline-block rounded-[4px] border border-border-default bg-[var(--status-info-soft)] px-1.5 py-0.5 text-[12px] text-status-info"
                >
                  {pc.text}
                </motion.span>
              ) : (
                <span key={i}>{pc.text}</span>
              ),
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
