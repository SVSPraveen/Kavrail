import { describe, it, expect } from 'vitest';
import { CircuitBreaker } from '../src/circuit-breaker.js';
import { validateJsonAgainstSchema } from '../src/json-repair.js';
import { redactPiiText } from '../src/pii-redactor.js';
import { buildChatCompletionsUrl } from '../src/router.js';

describe('Batch 2 audit regressions', () => {
  it('buildChatCompletionsUrl never double-appends /v1 on OpenAI-compat provider URLs', () => {
    expect(buildChatCompletionsUrl('https://integrate.api.nvidia.com/v1')).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect(buildChatCompletionsUrl('https://api.groq.com/openai/v1/')).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(buildChatCompletionsUrl('https://openrouter.ai/api/v1')).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(buildChatCompletionsUrl('https://generativelanguage.googleapis.com/v1beta/openai')).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(buildChatCompletionsUrl('http://127.0.0.1:8090')).toBe('http://127.0.0.1:8090/v1/chat/completions');
  });
  it('CircuitBreaker.isAvailable does not stamp half_open probes', () => {
    let now = 0;
    const breaker = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 1000, now: () => now });
    breaker.recordFailure('p1');
    expect(breaker.isAvailable('p1')).toBe(false);
    now = 1000;
    expect(breaker.isAvailable('p1')).toBe(true);
    expect(breaker.isAvailable('p1')).toBe(true); // read-only: still un-stamped
    expect(breaker.canAttempt('p1')).toBe(true); // claims single probe
    expect(breaker.isAvailable('p1')).toBe(false);
    expect(breaker.canAttempt('p1')).toBe(false);
  });

  it('redactPiiText scrubs Groq gsk_ and OpenRouter sk-or- keys', () => {
    const groq = redactPiiText('key gsk_FAKE1234567890ABCDEFGHIJ');
    expect(groq.text).toBe('key [REDACTED_SECRET]');
    expect(groq.count).toBe(1);
    const or = redactPiiText('key sk-or-v1-1234567890abcdef123456');
    expect(or.text).toBe('key [REDACTED_SECRET]');
    expect(or.count).toBe(1);
  });

  it('validateJsonAgainstSchema handles distinct schemas reusing the same $id without crashing', () => {
    const r1 = validateJsonAgainstSchema('{"a": 1}', {
      $id: 'https://example.com/shared',
      type: 'object',
      required: ['a'],
      properties: { a: { type: 'number' } },
    });
    const r2 = validateJsonAgainstSchema('{"b": "ok"}', {
      $id: 'https://example.com/shared',
      type: 'object',
      required: ['b'],
      properties: { b: { type: 'string' } },
    });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
  });
});
