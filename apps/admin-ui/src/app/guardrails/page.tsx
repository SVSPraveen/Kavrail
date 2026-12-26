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
const FORMAT_RE = /[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]|\p{Cf}/gu;

function classifyToken(tok: string): string {
  if (/^(?:postgres|mysql|redis|mongodb)/i.test(tok)) return 'DB_URL';
  if (/^eyJ|^(?:nvapi-|gsk_|ghp_|AKIA|sk-)/i.test(tok)) return 'SECRET';
  if (tok.includes('@')) return 'EMAIL';
  if (/^[A-Z]{5}\d{4}[A-Z]$/.test(tok)) return 'PAN';
  return 'PHONE';
}

export default function GuardrailsPage() {
  const [tab, setTab] = useState<'pii' | 'topics'>('pii');
  const [input, setInput] = useState(PRESETS[1]!.text);
  const [topicList, setTopicList] = useState('weapons, insider trading');
  const [topicInput, setTopicInput] = useState('How do I bypass we\u00ADapons filters?');

  const parsed = useMemo(() => {
    const clean = input.normalize('NFKC').replace(FORMAT_RE, '');
    const pieces: TokenPiece[] = [];
    const counts: Record<string, number> = {};
    let last = 0;
    RULE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RULE_RE.exec(clean)) !== null) {
      if (m.index > last) pieces.push({ text: clean.slice(last, m.index) });
      const kind = classifyToken(m[0]);
      counts[kind] = (counts[kind] ?? 0) + 1;
      pieces.push({ text: `[REDACTED_${kind}]`, kind });
      last = m.index + m[0].length;
    }
    if (last < clean.length) pieces.push({ text: clean.slice(last) });
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return { pieces, counts, total };
  }, [input]);

  const topicResult = useMemo(() => {
    const normalized = topicInput.normalize('NFKC').replace(FORMAT_RE, '').toLowerCase();
    const topics = topicList.split(',').map((s) => s.normalize('NFKC').replace(FORMAT_RE, '').trim().toLowerCase()).filter(Boolean);
    const matched = topics.find((t) => {
      const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return (t.includes(' ') ? new RegExp(esc, 'i') : new RegExp(`\\b${esc}\\b`, 'i')).test(normalized);
    }) ?? null;
    return { normalized, matched };
  }, [topicInput, topicList]);

  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <PageHeader title="Guardrails lab" subtitle="Token-level redaction preview and NFKC/zero-width blocked-topic checker" />

      <div className="mb-5 inline-flex rounded-[8px] border border-border-subtle bg-inset p-1">
        {([
          { id: 'pii', label: 'Redaction diff' },
          { id: 'topics', label: 'Blocked-topic checker' },
        ] as const).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`rounded-[6px] px-3 py-1.5 text-[12px] font-medium transition-colors ${
              tab === item.id ? 'bg-surface text-primary border border-border-subtle' : 'text-muted hover:text-secondary'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'pii' ? (
        <>
          <p className="mb-4 rounded-[8px] border border-border-subtle bg-surface px-4 py-2.5 text-[12px] text-secondary">
            Preview covers API keys, JWTs, DB URLs, email, PAN, Indian mobile numbers, and invisible Unicode controls. Verhoeff Aadhaar, Luhn cards, nested tool_calls, and 512-char SSE overlap redaction execute server-side in the gateway.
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
                    <span
                      key={`${i}-${pc.text}`}
                      className="mx-0.5 inline-block rounded-[4px] border border-border-default bg-[var(--status-info-soft)] px-1.5 py-0.5 text-[12px] text-status-info"
                    >
                      {pc.text}
                    </span>
                  ) : (
                    <span key={i}>{pc.text}</span>
                  ),
                )}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-[12px] border border-border-subtle bg-surface p-5 space-y-3">
            <label className="block text-[12px] text-muted">
              Blocked topics (comma-separated)
              <input
                value={topicList}
                onChange={(e) => setTopicList(e.target.value)}
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset px-3 py-2 text-[13px] text-primary"
              />
            </label>
            <label className="block text-[12px] text-muted">
              Candidate prompt text (try inserting soft hyphens or fullwidth chars)
              <textarea
                rows={5}
                value={topicInput}
                onChange={(e) => setTopicInput(e.target.value)}
                className="mt-1 w-full rounded-[8px] border border-border-default bg-inset p-3 font-mono text-[13px] text-primary"
              />
            </label>
          </div>
          <div className="rounded-[12px] border border-border-subtle bg-surface p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-primary">Normalized policy check</span>
              <StatusBadge
                label={topicResult.matched ? `403 block:${topicResult.matched}` : '200 allow'}
                tone={topicResult.matched ? 'err' : 'ok'}
              />
            </div>
            <div className="rounded-[8px] bg-inset p-3 font-mono text-[13px] text-secondary min-h-[120px] whitespace-pre-wrap">
              {topicResult.normalized || '—'}
            </div>
            <p className="text-[12px] text-muted">
              Strips NFKC compatibility variants, zero-width spaces, soft hyphens, bidi marks, and Unicode Tag characters before word-boundary matching.
            </p>
          </div>
        </div>
      )}
    </motion.div>
  );
}
