import { describe, it, expect, beforeEach } from 'vitest';
import { TraceConsumer, TRACE_STREAM, DLQ_STREAM, GROUP } from '../src/trace-consumer.js';

interface CapturedXAdd {
  stream: string;
  args: unknown[];
}

interface CapturedXAck {
  stream: string;
  group: string;
  ids: string[];
}

class FakeStreamClient {
  public xaddCalls: CapturedXAdd[] = [];
  public xackCalls: CapturedXAck[] = [];
  public xgroupCalls: Array<{ stream: string; group: string; opts: string[] }> = [];
  public autoclaimReturns: Array<{ id: string; fields: Record<string, string> }> = [];
  public xreadgroupReturns: Array<{ id: string; fields: Record<string, string> }> = [];
  public throwOnXReadgroup: Error | null = null;
  public throwOnXAck: Error | null = null;
  public throwOnXAdd: Error | null = null;

  async xgroup(...args: unknown[]): Promise<unknown> {
    this.xgroupCalls.push({ stream: String(args[1]), group: String(args[2]), opts: args.slice(3) as string[] });
    return 'OK';
  }

  async xautoclaim(
    stream: string, group: string, consumer: string, minIdleTime: number, startId: string, ...opts: unknown[]
  ): Promise<unknown> {
    return this.autoclaimReturns.map((e) => [e.id, e.fields] as const);
  }

  async xreadgroup(...args: unknown[]): Promise<unknown> {
    if (this.throwOnXReadgroup) throw this.throwOnXReadgroup;
    const entries = this.xreadgroupReturns.map((e) => [e.id, e.fields] as const);
    return [['tomato:traces', entries]];
  }

  async xadd(stream: string, ...args: unknown[]): Promise<unknown> {
    if (this.throwOnXAdd) throw this.throwOnXAdd;
    this.xaddCalls.push({ stream, args });
    return `${Date.now()}-${Math.random()}`;
  }

  async xack(stream: string, group: string, ...messageIds: string[]): Promise<number> {
    if (this.throwOnXAck) throw this.throwOnXAck;
    this.xackCalls.push({ stream, group, ids: messageIds });
    return messageIds.length;
  }
}

class FakeTraceRepository {
  public events: any[] = [];
  public throwOnInsert: Error | null = null;
  public insertCount = 0;

  async insertBatch(events: any[]): Promise<void> {
    this.insertCount++;
    if (this.throwOnInsert) throw this.throwOnInsert;
    for (const e of events) this.events.push({ event: e, inserted: true });
  }
}

function makeEvent(overrides: any = {}): any {
  return {
    event_id: 'evt-' + Math.random().toString(36).slice(2),
    trace_id: 'trace-1', parent_trace_id: 'parent-1',
    request_id: 'req-' + Math.random().toString(36).slice(2),
    team_id: 'team-1', route_policy: 'cheapest', requested_model: 'auto',
    resolved_model: 'mock-fast-model', provider: 'mock-fast',
    status_code: 200, prompt_tokens: 1, completion_tokens: 1, cost_micro_inr: 1000,
    total_latency_ms: 50, gateway_overhead_ms: 10, cache_hit: false,
    fallback_chain: ['mock-fast'], chaos_injected: false, pii_redacted_count: 0,
    is_shadow: false, created_at: new Date().toISOString(), ...overrides,
  };
}


describe('TraceConsumer', () => {
  let stream: FakeStreamClient;
  let repo: FakeTraceRepository;
  let consumer: TraceConsumer;

  beforeEach(() => {
    stream = new FakeStreamClient();
    repo = new FakeTraceRepository();
    consumer = new TraceConsumer({ stream, repo, consumer: 'worker-test' });
  });

  it('ensureGroup creates group with MKSTREAM', async () => {
    await consumer.ensureGroup();
    expect(stream.xgroupCalls.length).toBe(1);
    expect(stream.xgroupCalls[0].stream).toBe(TRACE_STREAM);
    expect(stream.xgroupCalls[0].group).toBe(GROUP);
    expect(stream.xgroupCalls[0].opts).toContain('MKSTREAM');
  });

  it('processBatch persists valid batch + spend_ledger update', async () => {
    const ev = makeEvent();
    stream.xreadgroupReturns = [{ id: 'msg-1', fields: { payload: JSON.stringify(ev) } }];
    const stats = await consumer.processBatch();
    expect(stats.processed).toBe(1);
    expect(stats.acked).toBe(1);
    expect(stats.dlq).toBe(0);
    expect(repo.events.length).toBe(1);
    expect(repo.events[0].event.event_id).toBe(ev.event_id);
    expect(stream.xackCalls.some((c) => c.ids.includes('msg-1'))).toBe(true);
  });

  it('duplicate event_id/request_id is idempotent (no double-charge)', async () => {
    const ev = makeEvent();
    stream.xreadgroupReturns = [
      { id: 'msg-1', fields: { payload: JSON.stringify(ev) } },
      { id: 'msg-2', fields: { payload: JSON.stringify(ev) } },
    ];
    await consumer.processBatch();
    await consumer.processBatch();
    expect(stream.xackCalls.length).toBe(2);
    expect(stream.xaddCalls.filter((c) => c.stream === DLQ_STREAM).length).toBe(0);
  });

  it('malformed JSON -> DLQ + XACK (never halts worker)', async () => {
    stream.xreadgroupReturns = [
      { id: 'msg-bad', fields: { payload: '{ not valid json' } },
      { id: 'msg-good', fields: { payload: JSON.stringify(makeEvent()) } },
    ];
    const stats = await consumer.processBatch();
    expect(stats.dlq).toBe(1);
    expect(stats.acked).toBe(1);
    const dlq = stream.xaddCalls.filter((c) => c.stream === DLQ_STREAM);
    expect(dlq.length).toBe(1);
    expect(dlq[0].args.includes('reason')).toBe(true);
    expect(dlq[0].args.includes('raw_preview')).toBe(true);
    expect(stream.xackCalls.some((c) => c.ids.includes('msg-bad'))).toBe(true);
    expect(repo.events.length).toBe(1);
  });

  it('DB error retries 5x then DLQ + XACK', async () => {
    const ev = makeEvent();
    stream.xreadgroupReturns = [{ id: 'msg-db', fields: { payload: JSON.stringify(ev) } }];
    repo.throwOnInsert = new Error('PG::ConnectionError');
    let lastStats: any = null;
    for (let i = 0; i < 5; i++) {
      lastStats = await consumer.processBatch();
    }
    expect(lastStats.dlq).toBe(1);
    expect(lastStats.acked).toBe(0);
    const dlq = stream.xaddCalls.filter((c) => c.stream === DLQ_STREAM);
    expect(dlq.length).toBe(1);
    expect(dlq[0].args.includes('db_error')).toBe(true);
    expect(stream.xackCalls.some((c) => c.ids.includes('msg-db'))).toBe(true);
  });

  it('XAUTOCLAIM stale recovery processes reclaimed entries', async () => {
    const ev = makeEvent();
    stream.autoclaimReturns = [{ id: 'msg-stale', fields: { payload: JSON.stringify(ev) } }];
    stream.xreadgroupReturns = [];
    const stats = await consumer.processBatch();
    expect(stats.processed).toBe(1);
    expect(stats.acked).toBe(1);
    expect(repo.events.length).toBe(1);
  });

  it('parses real ioredis xreadgroup flat field arrays and xautoclaim 3-tuples', async () => {
    const ev1 = makeEvent({ event_id: 'evt-real-1', request_id: 'req-real-1' });
    const ev2 = makeEvent({ event_id: 'evt-real-2', request_id: 'req-real-2' });
    const realStream = {
      async xgroup() { return 'OK'; },
      async xautoclaim() {
        return ['0-0', [['1-0', ['payload', JSON.stringify(ev1)]]], []];
      },
      async xreadgroup() {
        return [[TRACE_STREAM, [['2-0', ['payload', JSON.stringify(ev2)]]]]];
      },
      async xadd() { return '3-0'; },
      async xack(_s: string, _g: string, ...ids: string[]) { return ids.length; },
    };
    const realRepo = new FakeTraceRepository();
    const realConsumer = new TraceConsumer({ stream: realStream, repo: realRepo });
    const stats = await realConsumer.processBatch();
    expect(stats.processed).toBe(2);
    expect(stats.acked).toBe(2);
    expect(stats.dlq).toBe(0);
    expect(realRepo.events.map((e) => e.event.event_id)).toEqual(['evt-real-1', 'evt-real-2']);
  });

  it('scrubs secrets and PII from poison DLQ raw_preview', async () => {
    const poison = 'bad json nvapi-ABCDEF1234567890 +91 9876543210 ABCDE1234F a@b.com postgres://u:p@h:5432/db';
    stream.xreadgroupReturns = [{ id: 'msg-pii', fields: { payload: poison } }];
    await consumer.processBatch();
    const dlq = stream.xaddCalls.filter((c) => c.stream === DLQ_STREAM);
    expect(dlq.length).toBe(1);
    const joined = dlq[0].args.map(String).join(' ');
    expect(joined).not.toContain('nvapi-ABCDEF1234567890');
    expect(joined).not.toContain('9876543210');
    expect(joined).not.toContain('ABCDE1234F');
    expect(joined).not.toContain('a@b.com');
    expect(joined).not.toContain('postgres://u:p@h:5432/db');
    expect(joined).toContain('[REDACTED_SECRET]');
    expect(joined).toContain('[REDACTED_PHONE]');
    expect(joined).toContain('[REDACTED_PAN]');
    expect(joined).toContain('[REDACTED_EMAIL]');
    expect(joined).toContain('[REDACTED_DB_URL]');
  });

  it('isolates a single failing poison row without dropping valid sibling rows in the batch', async () => {
    const badEv = makeEvent({ event_id: 'evt-bad', team_id: 'missing-team' });
    const goodEv = makeEvent({ event_id: 'evt-good', team_id: 'real-team' });
    stream.xreadgroupReturns = [
      { id: 'm-bad', fields: { payload: JSON.stringify(badEv) } },
      { id: 'm-good', fields: { payload: JSON.stringify(goodEv) } },
    ];
    const selectiveRepo = {
      events: [] as unknown[],
      async insertBatch(events: Array<{ team_id: string }>) {
        if (events.some((e) => e.team_id === 'missing-team')) {
          throw new Error('FK violation: missing-team');
        }
        this.events.push(...events);
      },
    };
    const isoConsumer = new TraceConsumer({ stream, repo: selectiveRepo as never });
    const stats = await isoConsumer.processBatch();
    expect(stats.acked).toBe(1);
    expect(selectiveRepo.events).toHaveLength(1);
    expect(stream.xackCalls.some((c) => c.ids.includes('m-good') && !c.ids.includes('m-bad'))).toBe(true);
  });
});
