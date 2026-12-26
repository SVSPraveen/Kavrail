/**
 * Fail-closed PII & secret redactor for Kavrail (Apache-2.0, Copyright 2026 SVS Praveen).
 * Handles Unicode NFKC + zero-width stripping, Indian Aadhaar (Verhoeff), PAN,
 * Indian/E.164 phone numbers, emails, Luhn-checked cards, API keys, JWTs, DB URLs,
 * nested JSON tool_calls arguments, and chunk-split SSE streams (>=256-char overlap).
 */

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];

const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

// Strip zero-width, soft-hyphen, bidi controls, combining joiner, and Unicode Tags (U+E0000-U+E007F).
const ZERO_WIDTH_RE = /[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]|\p{Cf}/gu;
const MAX_WALK_DEPTH = 12;
const MAX_STREAM_BUFFER_CHARS = 8192;

export function normalizeText(input: string): string {
  return input.normalize('NFKC').replace(ZERO_WIDTH_RE, '');
}

export function isValidVerhoeff(digitsOnly: string): boolean {
  if (!/^\d{12}$/.test(digitsOnly)) return false;
  // UIDAI Aadhaar never starts with 0 or 1.
  if (digitsOnly[0] === '0' || digitsOnly[0] === '1') return false;
  let c = 0;
  for (let i = 0; i < digitsOnly.length; i++) {
    const ch = Number(digitsOnly[digitsOnly.length - 1 - i]);
    c = VERHOEFF_D[c]![VERHOEFF_P[i % 8]![ch]!]!;
  }
  return c === 0;
}

export function isValidLuhn(digitsOnly: string): boolean {
  if (!/^\d{13,19}$/.test(digitsOnly)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let n = Number(digitsOnly[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

// Secret patterns ordered from most-specific to broadest.
const SECRET_PATTERNS: RegExp[] = [
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^:\s/]+:[^@\s]+@[^\s"'<>]+/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-(?:proj-|live-|test-|or-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgsk_[A-Za-z0-9]{20,}\b/g,
  /\bnvapi-[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\btm_live_[A-Za-z0-9]+_[A-Za-z0-9_-]{6,}\b/g,
];

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PAN_RE = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
// Matches 12-digit candidates with optional spaces or hyphens.
const AADHAAR_CANDIDATE_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
// Matches 13-19 digit card candidates with optional spaces or hyphens.
const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;
// Indian mobile (+91 / 91 / 0 optional) or international E.164 phone.
const IN_PHONE_RE = /(?<!\d)(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}(?!\d)/g;
const E164_PHONE_RE = /(?<!\d)\+[1-9]\d{7,14}(?!\d)/g;

export interface RedactResult {
  text: string;
  count: number;
}

export function redactPiiText(raw: string): RedactResult {
  let text = normalizeText(raw);
  let count = 0;

  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    text = text.replace(re, () => {
      count += 1;
      return '[REDACTED_SECRET]';
    });
  }

  EMAIL_RE.lastIndex = 0;
  text = text.replace(EMAIL_RE, () => {
    count += 1;
    return '[REDACTED_EMAIL]';
  });

  CARD_CANDIDATE_RE.lastIndex = 0;
  text = text.replace(CARD_CANDIDATE_RE, (m) => {
    const digits = m.replace(/\D/g, '');
    if (!isValidLuhn(digits)) return m;
    count += 1;
    return '[REDACTED_CARD]';
  });

  AADHAAR_CANDIDATE_RE.lastIndex = 0;
  text = text.replace(AADHAAR_CANDIDATE_RE, (m) => {
    const digits = m.replace(/\D/g, '');
    if (!isValidVerhoeff(digits)) return m;
    count += 1;
    return '[REDACTED_AADHAAR]';
  });

  PAN_RE.lastIndex = 0;
  text = text.replace(PAN_RE, () => {
    count += 1;
    return '[REDACTED_PAN]';
  });

  IN_PHONE_RE.lastIndex = 0;
  text = text.replace(IN_PHONE_RE, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 12) return m;
    count += 1;
    return '[REDACTED_PHONE]';
  });

  E164_PHONE_RE.lastIndex = 0;
  text = text.replace(E164_PHONE_RE, () => {
    count += 1;
    return '[REDACTED_PHONE]';
  });

  return { text, count };
}

export function redactDeep<T>(input: T, depth = 0): { value: T; count: number } {
  if (depth > MAX_WALK_DEPTH) {
    // Fail closed: deeply nested untrusted payloads cannot bypass PII redaction.
    return { value: '[REDACTED_DEPTH_LIMIT]' as unknown as T, count: 1 };
  }
  if (input === null || input === undefined) {
    return { value: input, count: 0 };
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    // Parse JSON-encoded strings (e.g., OpenAI tool_calls[].function.arguments).
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const inner = redactDeep(parsed, depth + 1);
        if (inner.count > 0) {
          return { value: JSON.stringify(inner.value) as unknown as T, count: inner.count };
        }
      } catch {
        // Fall through to plain text redaction.
      }
    }
    const r = redactPiiText(input);
    return { value: r.text as unknown as T, count: r.count };
  }
  if (Array.isArray(input)) {
    let count = 0;
    const out = input.map((item) => {
      const r = redactDeep(item, depth + 1);
      count += r.count;
      return r.value;
    });
    return { value: out as unknown as T, count };
  }
  if (typeof input === 'object') {
    let count = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      const rk = redactPiiText(k);
      const r = redactDeep(v, depth + 1);
      count += rk.count + r.count;
      out[rk.text] = r.value;
    }
    return { value: out as T, count };
  }
  return { value: input, count: 0 };
}

// All regexes used by redactPiiText so StreamOverlapRedactor can avoid cutting across a match.
const OVERLAP_BOUNDARY_PATTERNS: RegExp[] = [
  ...SECRET_PATTERNS,
  EMAIL_RE,
  CARD_CANDIDATE_RE,
  AADHAAR_CANDIDATE_RE,
  PAN_RE,
  IN_PHONE_RE,
  E164_PHONE_RE,
];

/**
 * Overlap buffer redactor for SSE deltas so secrets/PII split across chunks
 * (e.g. `nvapi-` | `FAKE...`) are caught before bytes leave the gateway.
 *
 * Keeps the retained `overlapChars` tail RAW (unredacted) in `this.buffer` so
 * partial prefixes are never prematurely replaced before the suffix arrives.
 */
export class StreamOverlapRedactor {
  private buffer = '';
  public redactedCount = 0;

  constructor(private readonly overlapChars = 512) {}

  push(chunk: string): string {
    this.buffer += normalizeText(chunk);
    if (this.buffer.length <= this.overlapChars) return '';

    let cut = this.buffer.length - this.overlapChars;

    // Never cut across a non-whitespace token (e.g., split API key/email/PAN),
    // bounded to overlapChars lookback so an infinite unbroken non-whitespace stream stays bounded.
    if (cut > 0 && !/\s/.test(this.buffer[cut - 1]!) && !/\s/.test(this.buffer[cut]!)) {
      let tokenStart = cut;
      while (tokenStart > 0 && !/\s/.test(this.buffer[tokenStart - 1]!) && cut - tokenStart < this.overlapChars) {
        tokenStart -= 1;
      }
      if (tokenStart === 0 || /\s/.test(this.buffer[tokenStart - 1]!)) {
        cut = tokenStart;
      }
    }

    // Never cut across a multi-word PII/secret match (e.g. `+91 9876543210` or spaced Aadhaar).
    for (const re of OVERLAP_BOUNDARY_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(this.buffer)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (start < cut && end > cut) {
          cut = start;
        }
        if (m[0].length === 0) re.lastIndex += 1;
      }
    }

    if (cut <= 0) {
      if (this.buffer.length > MAX_STREAM_BUFFER_CHARS) {
        // Fail closed on pathological unbroken token streams instead of growing unboundedly.
        this.buffer = '';
        this.redactedCount += 1;
        return '[REDACTED_OVERSIZED_TOKEN]';
      }
      return '';
    }
    const head = this.buffer.slice(0, cut);
    this.buffer = this.buffer.slice(cut);
    const r = redactPiiText(head);
    this.redactedCount += r.count;
    return r.text;
  }

  flush(): string {
    if (!this.buffer) return '';
    const r = redactPiiText(this.buffer);
    this.redactedCount += r.count;
    this.buffer = '';
    return r.text;
  }
}

export function checkBlockedTopics(
  messages: Array<{ role: string; name?: string; content?: string | null; tool_calls?: unknown[] }>,
  blockedTopics: string[],
): string | null {
  if (!blockedTopics.length) return null;
  const haystacks: string[] = [];
  for (const m of messages) {
    if (typeof m.name === 'string' && m.name.length > 0) {
      haystacks.push(normalizeText(m.name).toLowerCase());
    }
    if (typeof m.content === 'string') {
      haystacks.push(normalizeText(m.content).toLowerCase());
    }
    if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      haystacks.push(normalizeText(JSON.stringify(m.tool_calls)).toLowerCase());
    }
  }
  if (!haystacks.length) return null;

  for (const rawTopic of blockedTopics) {
    const topic = normalizeText(rawTopic).trim().toLowerCase();
    if (!topic) continue;
    const escaped = topic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = topic.includes(' ')
      ? new RegExp(escaped, 'i')
      : new RegExp(`\\b${escaped}\\b`, 'i');
    for (const h of haystacks) {
      if (re.test(h)) return rawTopic;
    }
  }
  return null;
}
