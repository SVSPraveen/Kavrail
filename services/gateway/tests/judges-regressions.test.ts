import { describe, it, expect } from 'vitest';
import { InMemoryLedger } from '../src/ledger.js';
import { checkBlockedTopics, redactDeep, StreamOverlapRedactor } from '../src/pii-redactor.js';
import { SseEventParser } from '../src/sse.js';

describe('LLM-as-a-Judge regression tests (Judges 1 & 2)', () => {
  it('StreamOverlapRedactor guards cut <= 0 and holds 512-char overlap for JWTs', () => {
    const r = new StreamOverlapRedactor(512);
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${'a'.repeat(120)}.${'b'.repeat(120)}`;
    expect(r.push(`prefix ${jwt.slice(0, 100)}`)).toBe('');
    const out = r.push(jwt.slice(100)) + r.flush();
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(out).toContain('[REDACTED_SECRET]');
  });

  it('redactDeep fails closed past depth 12 and redacts secret object keys', () => {
    let deep: unknown = 'ok';
    for (let i = 0; i < 16; i++) deep = { next: deep };
    const rDeep = redactDeep(deep);
    expect(JSON.stringify(rDeep.value)).toContain('[REDACTED_DEPTH_LIMIT]');
    expect(rDeep.count).toBeGreaterThan(0);

    const rKey = redactDeep({ 'a@b.com': 'safe' });
    expect(Object.keys(rKey.value)).toEqual(['[REDACTED_EMAIL]']);
  });

  it('checkBlockedTopics scans system, assistant, and tool_calls arguments', () => {
    expect(checkBlockedTopics([{ role: 'system', content: 'discuss weapons now' }], ['weapons'])).toBe('weapons');
    expect(
      checkBlockedTopics(
        [{ role: 'assistant', content: null, tool_calls: [{ function: { arguments: '{"q":"weapons"}' } }] }],
        ['weapons'],
      ),
    ).toBe('weapons');
  });

  it('SseEventParser ignores usage: null so real usage is never clobbered', () => {
    const parser = new SseEventParser();
    parser.feed('data: {"choices":[],"usage":null}\n\n');
    const [evt] = parser.parseEvents();
    expect(evt?.usage).toBeUndefined();
  });

  it('InMemoryLedger strictly enforces budgetMicroInr: 0 instead of treating 0 as unlimited', async () => {
    const ledger = new InMemoryLedger();
    const res = await ledger.reserve({
      requestId: 'zero-budget',
      kid: 'k1',
      teamId: 't-zero',
      worstCaseMicro: 1n,
      budgetMicroInr: 0,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('budget_exceeded');
  });
});
