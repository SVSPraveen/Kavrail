/**
 * Kavrail CLI security, pinning, loop, and integer micro-unit budget guards.
 * Zero external runtime dependencies — Node 22+ stdlib only.
 * Apache-2.0 · Copyright 2026 SVS Praveen
 */
import crypto from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export function computeToolsHash(tools: McpToolDef[]): string {
  const canonical = [...tools]
    .map((t) => ({ name: t.name, description: t.description ?? '', inputSchema: t.inputSchema ?? {} }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return crypto.createHash('sha256').update(stableStringify(canonical)).digest('hex');
}

export interface PinEntry {
  hash: string;
  byName: Record<string, string>;
}

export class McpPinRegistry {
  private readonly pins = new Map<string, { hash: string; byName: Map<string, string> }>();

  verifyOrPin(serverId: string, tools: McpToolDef[]): {
    ok: boolean;
    pinned: boolean;
    hash: string;
    reason?: 'tool_mutated' | 'tool_added' | 'tool_removed';
    diffToolNames: string[];
  } {
    const hash = computeToolsHash(tools);
    const current = new Map<string, string>();
    for (const t of tools) {
      current.set(
        t.name,
        crypto
          .createHash('sha256')
          .update(stableStringify({ description: t.description ?? '', inputSchema: t.inputSchema ?? {} }))
          .digest('hex'),
      );
    }

    const existing = this.pins.get(serverId);
    if (!existing) {
      this.pins.set(serverId, { hash, byName: current });
      return { ok: true, pinned: true, hash, diffToolNames: [] };
    }
    if (existing.hash === hash) {
      return { ok: true, pinned: false, hash, diffToolNames: [] };
    }

    const diff: string[] = [];
    for (const [name, h] of current) {
      const prev = existing.byName.get(name);
      if (!prev || prev !== h) diff.push(name);
    }
    for (const name of existing.byName.keys()) {
      if (!current.has(name)) diff.push(name);
    }
    const reason =
      current.size > existing.byName.size
        ? 'tool_added'
        : current.size < existing.byName.size
          ? 'tool_removed'
          : 'tool_mutated';
    return { ok: false, pinned: false, hash, reason, diffToolNames: [...new Set(diff)].sort() };
  }

  saveToFile(filePath: string): void {
    const dir = path.dirname(filePath);
    mkdirSync(dir, { recursive: true });
    const serialized: Record<string, PinEntry> = {};
    for (const [serverId, entry] of this.pins) {
      const byName: Record<string, string> = {};
      for (const [name, toolHash] of entry.byName) {
        byName[name] = toolHash;
      }
      serialized[serverId] = { hash: entry.hash, byName };
    }
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmpPath, JSON.stringify({ version: 1, pins: serialized }, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(tmpPath, filePath);
  }

  loadFromFile(filePath: string): number {
    if (!existsSync(filePath)) return 0;
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as {
      version?: number;
      pins?: Record<string, { hash?: unknown; byName?: Record<string, unknown> }>;
    };
    if (!raw || typeof raw !== 'object' || !raw.pins || typeof raw.pins !== 'object') return 0;
    let loaded = 0;
    for (const [serverId, entry] of Object.entries(raw.pins)) {
      if (!entry || typeof entry.hash !== 'string' || !entry.byName || typeof entry.byName !== 'object') continue;
      const byName = new Map<string, string>();
      for (const [toolName, toolHash] of Object.entries(entry.byName)) {
        if (typeof toolHash === 'string') byName.set(toolName, toolHash);
      }
      this.pins.set(serverId, { hash: entry.hash, byName });
      loaded += 1;
    }
    return loaded;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const VOLATILE_KEYS = new Set([
  'timestamp',
  'ts',
  'time',
  'created_at',
  'updated_at',
  'at',
  'request_id',
  'requestId',
  'trace_id',
  'traceId',
  'nonce',
]);

function stripJitter(value: unknown, parentKey?: string): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (UUID_RE.test(value)) return '<UUID>';
    if (ISO_TS_RE.test(value)) return '<TS>';
    return value;
  }
  if (typeof value === 'number') {
    const isTsKey = parentKey ? /(^|_)(ts|time|timestamp|at)$/i.test(parentKey) : false;
    return isTsKey && Number.isFinite(value) && value > 1_600_000_000 ? '<EPOCH>' : value;
  }
  if (Array.isArray(value)) return value.map((item) => stripJitter(item));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
      out[k] = VOLATILE_KEYS.has(k) ? '<JITTER>' : stripJitter(v, k);
    }
    return out;
  }
  return value;
}

export class LoopDetector {
  private readonly history: string[] = [];

  constructor(private readonly maxWindow = 64, private readonly repeatThreshold = 3) {}

  record(toolName: string, args: unknown, errorClass = 'none'): {
    tripped: boolean;
    pattern: string | null;
    repeats: number;
    fingerprint: string;
  } {
    const fp = crypto
      .createHash('sha256')
      .update(stableStringify({ toolName, args: stripJitter(args), errorClass }))
      .digest('hex')
      .slice(0, 12);
    this.history.push(fp);
    if (this.history.length > this.maxWindow) this.history.shift();

    // Check single-tool repeat A -> A -> A.
    const sameCount = this.history.filter((h) => h === fp).length;
    if (sameCount >= this.repeatThreshold) {
      return { tripped: true, pattern: 'single_repeat', repeats: sameCount, fingerprint: fp };
    }

    // Check oscillating cycle A -> B -> A -> B.
    const n = this.history.length;
    if (
      n >= 4 &&
      this.history[n - 1] === this.history[n - 3] &&
      this.history[n - 2] === this.history[n - 4] &&
      this.history[n - 1] !== this.history[n - 2]
    ) {
      return { tripped: true, pattern: 'oscillating_cycle', repeats: 2, fingerprint: fp };
    }

    return { tripped: false, pattern: null, repeats: sameCount, fingerprint: fp };
  }
}

const VERHOEFF_D: readonly (readonly number[])[] = [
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

const VERHOEFF_P: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

const ZERO_WIDTH_RE = /[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]|\p{Cf}/gu;
const MAX_WALK_DEPTH = 12;

export function normalizeText(input: string): string {
  return input.normalize('NFKC').replace(ZERO_WIDTH_RE, '');
}

export function isValidVerhoeff(digitsOnly: string): boolean {
  if (!/^\d{12}$/.test(digitsOnly)) return false;
  if (digitsOnly[0] === '0' || digitsOnly[0] === '1') return false;
  let c = 0;
  for (let i = 0; i < digitsOnly.length; i++) {
    const ch = Number(digitsOnly[digitsOnly.length - 1 - i]);
    const pRow = VERHOEFF_P[i % 8];
    const dRow = VERHOEFF_D[c];
    if (!pRow || !dRow) return false;
    const pVal = pRow[ch];
    if (pVal === undefined) return false;
    const next = dRow[pVal];
    if (next === undefined) return false;
    c = next;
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

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^:\s/]+:[^@\s]+@[^\s"'<>]+/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-(?:proj-|live-|test-|or-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgsk_[A-Za-z0-9]{16,}\b/g,
  /\bnvapi-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\btm_live_[A-Za-z0-9]+_[A-Za-z0-9_-]{6,}\b/g,
];

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const AADHAAR_CANDIDATE_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const PAN_RE = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
const IN_PHONE_RE = /(?<!\d)(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}(?!\d)/g;
const E164_PHONE_RE = /(?<!\d)\+[1-9]\d{7,14}(?!\d)/g;

const URL_ENCODED_RUN_RE = /(?:[^\s"'<>]*%[0-9A-Fa-f]{2}){2,}[^\s"'<>]*/g;
const JSON_ESCAPE_RE = /\\u[0-9A-Fa-f]{4}|\\x[0-9A-Fa-f]{2}|\\\//g;
const BASE64_TOKEN_RE = /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/]{16,}={0,2}(?![A-Za-z0-9+/=_-])/g;

export const SECRET_PII_BOUNDARY_PATTERNS: readonly RegExp[] = [
  ...SECRET_PATTERNS,
  EMAIL_RE,
  CARD_CANDIDATE_RE,
  AADHAAR_CANDIDATE_RE,
  PAN_RE,
  IN_PHONE_RE,
  E164_PHONE_RE,
  URL_ENCODED_RUN_RE,
  JSON_ESCAPE_RE,
  BASE64_TOKEN_RE,
];

function decodeJsonEscapes(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function trySafeUrlDecode(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded === raw ? null : decoded;
  } catch {
    // Handle partial/mixed percent escapes safely without throwing.
    const partial = raw.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    return partial === raw ? null : partial;
  }
}

function tryDecodeBase64Printable(token: string): string | null {
  if (token.length < 16 || token.length % 4 === 1) return null;
  // Do not misclassify plain hex/UUID/API keys without padding or mixed case.
  if (/^[0-9a-f]+$/i.test(token)) return null;
  if (/^(?:nvapi-|gsk_|sk-|AIza|ghp_|github_pat_|AKIA|xox|tm_live_|eyJ)/.test(token)) return null;
  try {
    const buf = Buffer.from(token, 'base64');
    if (buf.length < 12) return null;
    const text = buf.toString('utf8');
    // Require printable ASCII/whitespace so random binary tokens never cause false positives.
    if (!/^[\x09\x0A\x0D\x20-\x7E]+$/.test(text)) return null;
    return text;
  } catch {
    return null;
  }
}

function countDirectMatches(input: string): number {
  let text = normalizeText(input);
  let count = 0;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    text = text.replace(re, () => {
      count += 1;
      return ' ';
    });
  }
  EMAIL_RE.lastIndex = 0;
  text = text.replace(EMAIL_RE, () => {
    count += 1;
    return ' ';
  });
  CARD_CANDIDATE_RE.lastIndex = 0;
  text = text.replace(CARD_CANDIDATE_RE, (m) => {
    if (!isValidLuhn(m.replace(/\D/g, ''))) return m;
    count += 1;
    return ' ';
  });
  AADHAAR_CANDIDATE_RE.lastIndex = 0;
  text = text.replace(AADHAAR_CANDIDATE_RE, (m) => {
    if (!isValidVerhoeff(m.replace(/\D/g, ''))) return m;
    count += 1;
    return ' ';
  });
  PAN_RE.lastIndex = 0;
  text = text.replace(PAN_RE, () => {
    count += 1;
    return ' ';
  });
  IN_PHONE_RE.lastIndex = 0;
  text = text.replace(IN_PHONE_RE, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length < 10 || d.length > 12) return m;
    count += 1;
    return ' ';
  });
  E164_PHONE_RE.lastIndex = 0;
  text.replace(E164_PHONE_RE, () => {
    count += 1;
    return ' ';
  });
  return count;
}

export function decodeObfuscatedViews(input: string): Array<{ view: string; encoding: 'url' | 'json_escape' | 'base64' }> {
  const normalized = normalizeText(input);
  const views: Array<{ view: string; encoding: 'url' | 'json_escape' | 'base64' }> = [];

  if (/%[0-9A-Fa-f]{2}/.test(normalized)) {
    const urlDecoded = trySafeUrlDecode(normalized);
    if (urlDecoded) views.push({ view: normalizeText(urlDecoded), encoding: 'url' });
  }
  if (JSON_ESCAPE_RE.test(normalized)) {
    const jsonDecoded = decodeJsonEscapes(normalized);
    if (jsonDecoded !== normalized) views.push({ view: normalizeText(jsonDecoded), encoding: 'json_escape' });
  }
  BASE64_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BASE64_TOKEN_RE.exec(normalized)) !== null) {
    const decoded = tryDecodeBase64Printable(m[0]);
    if (decoded) views.push({ view: normalizeText(decoded), encoding: 'base64' });
  }
  return views;
}

export interface SecretSwapResult {
  redacted: string;
  swappedCount: number;
  obfuscatedCount: number;
}

export interface VaultOptions {
  ttlMs?: number;
}

export class ReversibleVault {
  private readonly forward = new Map<string, string>();
  private readonly reverse = new Map<string, { secret: string; expiresAt: number | null }>();
  private readonly salt = crypto.randomBytes(16).toString('hex');
  private readonly ttlMs: number | null;

  constructor(options: VaultOptions = {}) {
    this.ttlMs = options.ttlMs ?? null;
  }

  private tokenize(secret: string, nowMs = Date.now()): string {
    let token = this.forward.get(secret);
    if (!token) {
      const digest = crypto.createHmac('sha256', this.salt).update(secret).digest('hex').slice(0, 8);
      token = `<KV_SEC_${digest}>`;
      this.forward.set(secret, token);
      this.reverse.set(token, {
        secret,
        expiresAt: this.ttlMs === null ? null : nowMs + this.ttlMs,
      });
    }
    return token;
  }

  scrub(text: string): SecretSwapResult {
    let out = normalizeText(text);
    let swappedCount = 0;
    let obfuscatedCount = 0;

    // 1. Direct secret patterns (most-specific first).
    for (const re of SECRET_PATTERNS) {
      re.lastIndex = 0;
      out = out.replace(re, (m) => {
        swappedCount += 1;
        return this.tokenize(m);
      });
    }

    // 2. Obfuscated JSON-escape sequences (e.g. \u006evapi-... or postgres:\/\/...).
    JSON_ESCAPE_RE.lastIndex = 0;
    if (JSON_ESCAPE_RE.test(out)) {
      const decodedWhole = decodeJsonEscapes(out);
      if (decodedWhole !== out && countDirectMatches(decodedWhole) > 0) {
        out = out.replace(/[^\s"'<>]+/g, (segment) => {
          JSON_ESCAPE_RE.lastIndex = 0;
          if (!JSON_ESCAPE_RE.test(segment)) return segment;
          const d = decodeJsonEscapes(segment);
          if (countDirectMatches(d) > 0) {
            swappedCount += 1;
            obfuscatedCount += 1;
            return this.tokenize(segment);
          }
          return segment;
        });
      }
    }

    // 3. Obfuscated URL-encoded tokens (e.g. postgres%3A%2F%2Fuser%3Apass%40host).
    if (/%[0-9A-Fa-f]{2}/.test(out)) {
      URL_ENCODED_RUN_RE.lastIndex = 0;
      out = out.replace(URL_ENCODED_RUN_RE, (segment) => {
        const d = trySafeUrlDecode(segment);
        if (d && countDirectMatches(d) > 0) {
          swappedCount += 1;
          obfuscatedCount += 1;
          return this.tokenize(segment);
        }
        return segment;
      });
    }

    // 4. Obfuscated base64-encoded secrets/PII.
    BASE64_TOKEN_RE.lastIndex = 0;
    out = out.replace(BASE64_TOKEN_RE, (token) => {
      const decoded = tryDecodeBase64Printable(token);
      if (decoded && countDirectMatches(decoded) > 0) {
        swappedCount += 1;
        obfuscatedCount += 1;
        return this.tokenize(token);
      }
      return token;
    });

    // 5. Direct PII patterns (email, Luhn card, Verhoeff Aadhaar, PAN, Indian/E.164 phone).
    EMAIL_RE.lastIndex = 0;
    out = out.replace(EMAIL_RE, (m) => {
      swappedCount += 1;
      return this.tokenize(m);
    });

    CARD_CANDIDATE_RE.lastIndex = 0;
    out = out.replace(CARD_CANDIDATE_RE, (m) => {
      if (!isValidLuhn(m.replace(/\D/g, ''))) return m;
      swappedCount += 1;
      return this.tokenize(m);
    });

    AADHAAR_CANDIDATE_RE.lastIndex = 0;
    out = out.replace(AADHAAR_CANDIDATE_RE, (m) => {
      if (!isValidVerhoeff(m.replace(/\D/g, ''))) return m;
      swappedCount += 1;
      return this.tokenize(m);
    });

    PAN_RE.lastIndex = 0;
    out = out.replace(PAN_RE, (m) => {
      swappedCount += 1;
      return this.tokenize(m);
    });

    IN_PHONE_RE.lastIndex = 0;
    out = out.replace(IN_PHONE_RE, (m) => {
      const digits = m.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 12) return m;
      swappedCount += 1;
      return this.tokenize(m);
    });

    E164_PHONE_RE.lastIndex = 0;
    out = out.replace(E164_PHONE_RE, (m) => {
      swappedCount += 1;
      return this.tokenize(m);
    });

    return { redacted: out, swappedCount, obfuscatedCount };
  }

  scrubDeep<T>(input: T, depth = 0): { value: T; swappedCount: number; obfuscatedCount: number } {
    if (depth > MAX_WALK_DEPTH) {
      // Fail closed on deeply nested untrusted payloads.
      return { value: '<KV_SEC_DEPTH_LIMIT>' as unknown as T, swappedCount: 1, obfuscatedCount: 0 };
    }
    if (input === null || input === undefined) {
      return { value: input, swappedCount: 0, obfuscatedCount: 0 };
    }
    if (typeof input === 'string') {
      const trimmed = input.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          const inner = this.scrubDeep(parsed, depth + 1);
          if (inner.swappedCount > 0) {
            return {
              value: JSON.stringify(inner.value) as unknown as T,
              swappedCount: inner.swappedCount,
              obfuscatedCount: inner.obfuscatedCount,
            };
          }
        } catch {
          // Fall through to plain string scrubbing.
        }
      }
      const r = this.scrub(input);
      return { value: r.redacted as unknown as T, swappedCount: r.swappedCount, obfuscatedCount: r.obfuscatedCount };
    }
    if (Array.isArray(input)) {
      let swappedCount = 0;
      let obfuscatedCount = 0;
      const out = input.map((item) => {
        const r = this.scrubDeep(item, depth + 1);
        swappedCount += r.swappedCount;
        obfuscatedCount += r.obfuscatedCount;
        return r.value;
      });
      return { value: out as unknown as T, swappedCount, obfuscatedCount };
    }
    if (typeof input === 'object') {
      let swappedCount = 0;
      let obfuscatedCount = 0;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
        const rk = this.scrub(k);
        const rv = this.scrubDeep(v, depth + 1);
        swappedCount += rk.swappedCount + rv.swappedCount;
        obfuscatedCount += rk.obfuscatedCount + rv.obfuscatedCount;
        out[rk.redacted] = rv.value;
      }
      return { value: out as T, swappedCount, obfuscatedCount };
    }
    return { value: input, swappedCount: 0, obfuscatedCount: 0 };
  }

  restoreForAllowlistedSink(text: string, sinkId: string, allowlist: Set<string>, nowMs = Date.now()): string {
    // Fail-closed: NEVER restore secrets into arbitrary shell/curl sinks or expired entries.
    if (!allowlist.has(sinkId)) return text;
    return text.replace(/<KV_SEC_[0-9a-f]{8}>/g, (tok) => {
      const entry = this.reverse.get(tok);
      if (!entry) return tok;
      if (entry.expiresAt !== null && nowMs > entry.expiresAt) return tok;
      return entry.secret;
    });
  }
}

export const MICRO_PER_UNIT = 1_000_000n;

export function toMicroUnits(amount: number | string | bigint): bigint {
  if (typeof amount === 'bigint') {
    if (amount < 0n) throw new RangeError('Amount must be non-negative');
    return amount;
  }
  if (typeof amount === 'string') {
    const trimmed = amount.trim();
    if (!/^\d+(?:\.\d{1,6})?$/.test(trimmed)) {
      throw new RangeError(`Invalid decimal amount: ${amount}`);
    }
    const [whole = '0', frac = ''] = trimmed.split('.');
    return BigInt(whole) * MICRO_PER_UNIT + BigInt(frac.padEnd(6, '0'));
  }
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e15) {
    throw new RangeError(`Amount out of range: ${amount}`);
  }
  const fixed = amount.toFixed(6);
  const [whole = '0', frac = '000000'] = fixed.split('.');
  return BigInt(whole) * MICRO_PER_UNIT + BigInt(frac);
}

export class MicroBudgetCap {
  private readonly leases = new Map<string, bigint>();
  private readonly settledIds = new Set<string>();
  private spentMicro = 0n;
  private reservedMicro = 0n;
  private seq = 0;

  constructor(private readonly limitMicro: bigint | null) {
    if (limitMicro !== null && limitMicro < 0n) {
      throw new RangeError('Budget limit must be non-negative or null');
    }
  }

  remaining(): bigint | null {
    if (this.limitMicro === null) return null;
    const rem = this.limitMicro - this.spentMicro - this.reservedMicro;
    return rem < 0n ? 0n : rem;
  }

  spent(): bigint {
    return this.spentMicro;
  }

  reserved(): bigint {
    return this.reservedMicro;
  }

  reserve(estimatedMicro: bigint): { ok: boolean; leaseId?: string; remainingMicro: bigint | null } {
    if (estimatedMicro < 0n) throw new RangeError('Reserve amount must be non-negative');
    if (this.limitMicro !== null) {
      // Strictly enforce limit === 0n (rejects every call, even 0-cost estimates if limit is 0n).
      if (this.limitMicro === 0n || this.spentMicro + this.reservedMicro + estimatedMicro > this.limitMicro) {
        return { ok: false, remainingMicro: this.remaining() };
      }
    }
    this.seq += 1;
    const leaseId = `lease_${this.seq}`;
    this.leases.set(leaseId, estimatedMicro);
    this.reservedMicro += estimatedMicro;
    return { ok: true, leaseId, remainingMicro: this.remaining() };
  }

  settle(leaseId: string, actualMicro: bigint): void {
    if (actualMicro < 0n) throw new RangeError('Actual cost must be non-negative');
    if (this.settledIds.has(leaseId)) return;
    const held = this.leases.get(leaseId);
    if (held === undefined) return;
    this.leases.delete(leaseId);
    this.settledIds.add(leaseId);
    // Bound settledIds growth for long-running sessions.
    if (this.settledIds.size > 4096) {
      const oldest = this.settledIds.values().next().value;
      if (oldest !== undefined) this.settledIds.delete(oldest);
    }
    this.reservedMicro -= held;
    if (this.reservedMicro < 0n) this.reservedMicro = 0n;
    this.spentMicro += actualMicro;
  }

  release(leaseId: string): void {
    this.settle(leaseId, 0n);
  }
}

export function estimateMicroCost(
  promptTokens: number,
  completionTokens: number,
  inputPer1mMicro = 250_000n,
  outputPer1mMicro = 1_000_000n,
): bigint {
  const p = BigInt(Math.max(0, Math.ceil(Number.isFinite(promptTokens) ? promptTokens : 0)));
  const c = BigInt(Math.max(0, Math.ceil(Number.isFinite(completionTokens) ? completionTokens : 0)));
  const numerator = p * inputPer1mMicro + c * outputPer1mMicro;
  if (numerator === 0n) return 0n;
  return (numerator + 999_999n) / 1_000_000n;
}
