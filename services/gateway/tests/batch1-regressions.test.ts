import { describe, it, expect } from 'vitest';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { SseEventParser } from '../src/sse.js';
import { Router } from '../src/router.js';

describe('Batch 1 audit regressions', () => {
  it('half_open probe stuck on client abort is released immediately via releaseProbe()', () => {
    let now = 0;
    const breaker = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 1000, now: () => now });
    breaker.recordFailure('p1');
    breaker.recordFailure('p1');
    expect(breaker.canAttempt('p1')).toBe(false);
    now = 1000;
    expect(breaker.canAttempt('p1')).toBe(true); // single probe
    expect(breaker.canAttempt('p1')).toBe(false); // second blocked
    breaker.releaseProbe('p1');
    expect(breaker.canAttempt('p1')).toBe(true); // re-admitted immediately
  });

  it('half_open probe auto-expires after cooldown if never settled', () => {
    let now = 0;
    const breaker = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 1000, now: () => now });
    breaker.recordFailure('p1');
    now = 1000;
    expect(breaker.canAttempt('p1')).toBe(true);
    expect(breaker.canAttempt('p1')).toBe(false);
    now = 2000;
    expect(breaker.canAttempt('p1')).toBe(true);
  });

  it('SseEventParser supports data: without leading space and flushes trailing UTF-8', () => {
    const parser = new SseEventParser();
    const rupee = Buffer.from('₹', 'utf8'); // 3 bytes
    parser.feed(Buffer.concat([Buffer.from('data:{"text":"'), rupee.subarray(0, 2)]));
    parser.feed(Buffer.concat([rupee.subarray(2), Buffer.from('"}\n\n')]));
    const events = parser.parseEvents();
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.data)).toEqual({ text: '₹' });
    // Trailing incomplete multi-byte sequence flushed via decoder.end().
    parser.feed(Buffer.concat([Buffer.from('data:'), Buffer.from([0xe2, 0x82])]));
    const flushed = parser.flush();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]!.data.length).toBeGreaterThan(0);
  });

  it('Router strips trailing slashes from MOCK_PROVIDER_URL', () => {
    const router = new Router({
      providers: [
        {
          id: 'mock-fast',
          base_url: 'http://mock-provider:8090/',
          env_key: 'MOCK_PROVIDER_URL',
          enabled_by_default: false,
          allowed_for_shadow: true,
          priority: 1,
          pricing_note: 'test',
          models: [{ id: 'm1', input_micro_inr_per_1m: 0, output_micro_inr_per_1m: 0, quality_rank: 5, latency_rank_ms: 10, supports_tools: true, supports_stream: true }],
        },
      ],
      env: { MOCK_PROVIDER_URL: 'http://127.0.0.1:9999///' },
    });
    const cands = router.resolveCandidates({ model: 'auto' }, 'cheapest', ['mock-fast']);
    expect(cands[0]?.baseUrl).toBe('http://127.0.0.1:9999');
  });
});
