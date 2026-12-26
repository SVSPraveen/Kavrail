import { TraceEventSchema, type TraceEvent } from '@tomato/contracts';

export const TRACE_STREAM = 'tomato:traces';
export const DLQ_STREAM = 'tomato:traces:dlq';
export const GROUP = 'tomato-trace-workers';
export const MAX_RETRIES = 5;
export const CLAIM_IDLE_MS = 30_000;

export interface StreamMessage {
  id: string;
  fields: Record<string, string>;
}

export interface StreamClient {
  xgroup(...args: unknown[]): Promise<unknown>;
  xautoclaim(stream: string, group: string, consumer: string, minIdleTime: number, startId: string, ...opts: unknown[]): Promise<unknown>;
  xreadgroup(...args: unknown[]): Promise<unknown>;
  xadd(stream: string, ...args: unknown[]): Promise<unknown>;
  xack(stream: string, group: string, ...messageIds: string[]): Promise<number>;
}

export interface TraceRepository {
  insertBatch(events: TraceEvent[]): Promise<void>;
}

export interface BatchStats {
  processed: number;
  acked: number;
  dlq: number;
}

function parseRedisFields(rawFields: unknown): Record<string, string> {
  if (Array.isArray(rawFields)) {
    const out: Record<string, string> = {};
    for (let i = 0; i + 1 < rawFields.length; i += 2) {
      out[String(rawFields[i])] = String(rawFields[i + 1]);
    }
    return out;
  }
  if (rawFields !== null && typeof rawFields === 'object') {
    return rawFields as Record<string, string>;
  }
  return {};
}

function normalizeEntryList(list: unknown): StreamMessage[] {
  if (!Array.isArray(list)) return [];
  const entries: StreamMessage[] = [];
  for (const e of list) {
    if (Array.isArray(e) && e.length >= 2 && typeof e[0] === 'string') {
      entries.push({ id: e[0], fields: parseRedisFields(e[1]) });
    }
  }
  return entries;
}

function normalizeStreamResult(raw: unknown): StreamMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  // Real ioredis xautoclaim returns [nextStartId, [[id, [k, v, ...]], ...], deletedIds].
  if (typeof raw[0] === 'string' && Array.isArray(raw[1])) {
    return normalizeEntryList(raw[1]);
  }
  // Direct array of [id, fields] tuples (mocked xautoclaim).
  if (Array.isArray(raw[0]) && raw[0].length === 2 && typeof raw[0][0] === 'string' && !Array.isArray(raw[0][1])) {
    return normalizeEntryList(raw);
  }
  // Real ioredis xreadgroup returns [[streamName, [[id, [k, v, ...]], ...]]].
  const entries: StreamMessage[] = [];
  for (const stream of raw) {
    if (!Array.isArray(stream) || stream.length < 2 || !Array.isArray(stream[1])) continue;
    entries.push(...normalizeEntryList(stream[1]));
  }
  return entries;
}

export class TraceConsumer {
  private readonly stream: StreamClient;
  private readonly repo: TraceRepository;
  private readonly consumer: string;
  private readonly attempts = new Map<string, number>();

  constructor({ stream, repo, consumer = 'tomato-worker-1' }: TraceConsumerOptions) {
    this.stream = stream;
    this.repo = repo;
    this.consumer = consumer;
  }

  async ensureGroup(): Promise<void> {
    try {
      await this.stream.xgroup('CREATE', TRACE_STREAM, GROUP, '0', 'MKSTREAM');
    } catch (err) {
      const message = String((err as Error)?.message ?? err);
      if (!/BUSYGROUP/.test(message)) throw err;
    }
  }

  async processBatch(): Promise<BatchStats> {
    let dlq = 0;
    let acked = 0;

    const reclaimed = normalizeStreamResult(
      await this.stream.xautoclaim(TRACE_STREAM, GROUP, this.consumer, CLAIM_IDLE_MS, '0-0', 'COUNT', 100),
    );
    const fresh = normalizeStreamResult(
      await this.stream.xreadgroup(
        'GROUP', GROUP, this.consumer,
        'COUNT', 100, 'BLOCK', 1000,
        'STREAMS', TRACE_STREAM, '>',
      ),
    );

    const entries = [...reclaimed, ...fresh];
    const valid: Array<{ id: string; event: TraceEvent }> = [];

    for (const entry of entries) {
      let event: TraceEvent;
      try {
        const parsed = JSON.parse(entry.fields.payload ?? '');
        event = TraceEventSchema.parse(parsed);
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'invalid_payload';
        const raw = entry.fields.payload ?? '';
        await this.stream.xadd(
          DLQ_STREAM, 'MAXLEN', '~', '1000', '*',
          'reason', scrubDlqPreview(reason), 'raw_preview', scrubDlqPreview(raw), 'failed_at', isoNow(),
        );
        await this.stream.xack(TRACE_STREAM, GROUP, entry.id);
        dlq += 1;
        continue;
      }
      valid.push({ id: entry.id, event });
    }

    if (valid.length === 0) return { processed: entries.length, acked: 0, dlq };

    try {
      await this.repo.insertBatch(valid.map((v) => v.event));
      await this.stream.xack(TRACE_STREAM, GROUP, ...valid.map((v) => v.id));
      acked = valid.length;
      for (const v of valid) this.attempts.delete(v.id);
      return { processed: entries.length, acked, dlq };
    } catch {
      // Isolate poison rows (e.g. missing team_id FK) so valid traces in the same batch still persist.
      const toAck: string[] = [];
      for (const v of valid) {
        try {
          await this.repo.insertBatch([v.event]);
          toAck.push(v.id);
          acked += 1;
          this.attempts.delete(v.id);
        } catch {
          const n = (this.attempts.get(v.id) ?? 0) + 1;
          this.attempts.set(v.id, n);
          if (n >= MAX_RETRIES) {
            await this.stream.xadd(
              DLQ_STREAM, 'MAXLEN', '~', '1000', '*',
              'reason', 'db_error', 'raw_preview', scrubDlqPreview(JSON.stringify(v.event)), 'failed_at', isoNow(),
            );
            toAck.push(v.id);
            dlq += 1;
            this.attempts.delete(v.id);
          }
        }
      }
      if (toAck.length > 0) {
        await this.stream.xack(TRACE_STREAM, GROUP, ...toAck);
      }
      return { processed: entries.length, acked, dlq };
    }
  }
}

function isoNow(): string { return new Date().toISOString(); }

/**
 * Scrub common secrets and PII shapes before writing poison/failed previews to
 * DLQ_STREAM so dead-letter logs never store raw credentials or user identifiers (L-004/L-015).
 */
export function scrubDlqPreview(raw: string): string {
  // Normalize & redact BEFORE slicing so obfuscated or boundary-spanning secrets never leak (L-015).
  return raw
    .normalize('NFKC')
    .replace(/[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]|\p{Cf}/gu, '')
    .replace(/\b(?:postgres(?:ql)?|mysql|redis(?:s)?|mongodb(?:\+srv)?):\/\/[^\s"'<>]+/gi, '[REDACTED_DB_URL]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_SECRET]')
    .replace(/\b(?:sk-|nvapi-|gsk_|AIza|ghp_|github_pat_|AKIA|xox[baprs]-|tm_live_)[A-Za-z0-9._-]{8,}\b/g, '[REDACTED_SECRET]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[REDACTED_PAN]')
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, (m) => {
      const d = m.replace(/\D/g, '');
      if (d.length < 13 || d.length > 19) return m;
      let sum = 0; let alt = false;
      for (let i = d.length - 1; i >= 0; i--) {
        let n = Number(d[i]);
        if (alt) { n *= 2; if (n > 9) n -= 9; }
        sum += n; alt = !alt;
      }
      return sum % 10 === 0 ? '[REDACTED_CARD]' : m;
    })
    .replace(/(?:\+91[\s.-]?|91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}\b/g, '[REDACTED_PHONE]')
    .replace(/(?<!\d)\+[1-9]\d{7,14}(?!\d)/g, '[REDACTED_PHONE]')
    .replace(/\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g, '[REDACTED_AADHAAR]')
    .slice(0, 500);
}

export interface TraceConsumerOptions {
  stream: StreamClient;
  repo: TraceRepository;
  consumer?: string;
}
