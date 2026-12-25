import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { z } from 'zod';
import { MICRO_INR_PER_INR, inrToMicro, microToInr, calcCostMicroInr } from '../src/money.js';
import {
  ChatCompletionRequestSchema,
  TraceEventSchema,
  RefundDecisionSchema,
  ProvidersConfigSchema,
  EvalTeamRequestSchema,
  EvalTeamResponseSchema,
  type ProvidersConfig,
  type TraceEvent,
} from '../src/schemas.js';
import { exportSchemas, refundDecisionJsonSchema, traceEventJsonSchema } from '../src/export-schemas.js';

describe('money (integer micro_inr, 1 INR = 1_000_000 micro_inr)', () => {
  it('MICRO_INR_PER_INR is exactly 1_000_000n', () => {
    expect(MICRO_INR_PER_INR).toBe(1_000_000n);
  });

  it('inrToMicro converts INR to micro_inr exactly', () => {
    expect(inrToMicro(0n)).toBe(0n);
    expect(inrToMicro(1n)).toBe(1_000_000n);
    expect(inrToMicro(2)).toBe(2_000_000n);
    expect(inrToMicro(1.5)).toBe(1_500_000n); // ceil path: sub-rupee never rounds to 0
  });

  it('inrToMicro avoids IEEE-754 float error (no silent collapse to 0)', () => {
    expect(inrToMicro(0.14)).toBe(140_000n);
    expect(inrToMicro(0.29)).toBe(290_000n);
    expect(inrToMicro(0.0000001)).toBe(1n); // sub-paisa ceils to 1 micro_inr
    expect(inrToMicro(0.1400001)).toBe(140_001n); // >6 dp ceils up
  });

  it('inrToMicro rejects astronomical values that produce scientific notation', () => {
    expect(() => inrToMicro(1e21)).toThrow(RangeError);
    expect(() => inrToMicro(1e16)).toThrow(RangeError);
  });

  it('microToInr converts micro_inr to INR exactly', () => {
    expect(microToInr(0n)).toBe(0);
    expect(microToInr(1_000_000n)).toBe(1);
    expect(microToInr(2_500_000)).toBe(2.5);
  });

  it('calcCostMicroInr rounds up (ceil) so sub-paisa calls never round to 0', () => {
    // 1000 prompt tokens @ ₹4.64 per 1M = 4640 micro_inr exactly
    expect(calcCostMicroInr(1000n, 0n, 4_640_000n, 0n)).toBe(4640n);
    // 500 completion tokens @ ₹7.424 per 1M = 3712 micro_inr exactly
    expect(calcCostMicroInr(0n, 500n, 0n, 7_424_000n)).toBe(3712n);
    // combined
    expect(calcCostMicroInr(1000n, 500n, 4_640_000n, 7_424_000n)).toBe(8352n);
    // sub-paisa: 1 token at 1 micro_inr per 1M must ceil to 1, never silently 0
    expect(calcCostMicroInr(1n, 0n, 1n, 0n)).toBe(1n);
    expect(calcCostMicroInr(0n, 1n, 0n, 1n)).toBe(1n);
    // number inputs work too
    expect(calcCostMicroInr(1000, 0, 4640000, 0)).toBe(4640n);
  });

  const badValues: (bigint | number)[] = [-1n, -1, NaN, Infinity, -Infinity];
  it.each(badValues)('inrToMicro rejects %s', (v) => {
    expect(() => inrToMicro(v)).toThrow(RangeError);
  });
  it.each(badValues)('microToInr rejects %s', (v) => {
    expect(() => microToInr(v)).toThrow(RangeError);
  });
  it('calcCostMicroInr rejects negative, NaN, Infinity inputs', () => {
    expect(() => calcCostMicroInr(-1n, 0n, 1n, 1n)).toThrow(RangeError);
    expect(() => calcCostMicroInr(1n, -1n, 1n, 1n)).toThrow(RangeError);
    expect(() => calcCostMicroInr(1n, 0n, -1n, 1n)).toThrow(RangeError);
    expect(() => calcCostMicroInr(1n, 0n, 1n, -1n)).toThrow(RangeError);
    expect(() => calcCostMicroInr(1, 0, NaN, 1)).toThrow(RangeError);
    expect(() => calcCostMicroInr(1, 0, 1, Infinity)).toThrow(RangeError);
  });
});

describe('ChatCompletionRequest (accepts "auto" / unknown models)', () => {
  const base = { model: 'auto', messages: [{ role: 'user' as const, content: 'hello' }] };

  it('accepts model "auto" and any unknown model string', () => {
    expect(ChatCompletionRequestSchema.safeParse({ ...base, model: 'auto' }).success).toBe(true);
    expect(ChatCompletionRequestSchema.safeParse({ ...base, model: 'totally-unknown-model' }).success).toBe(true);
    expect(ChatCompletionRequestSchema.safeParse({ ...base, model: 'groq/llama-3.1-8b-instant' }).success).toBe(true);
  });

  it('accepts stream, stream_options, tools, tool_choice, temperature, max_tokens, response_format', () => {
    const req = {
      ...base,
      stream: true,
      stream_options: { include_usage: true },
      tools: [
        {
          type: 'function',
          function: { name: 'get_weather', description: 'weather', parameters: { type: 'object', properties: {} } },
        },
      ],
      tool_choice: 'required',
      temperature: 0.7,
      max_tokens: 128,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'reply', schema: { type: 'object' }, strict: true },
      },
    };
    expect(ChatCompletionRequestSchema.safeParse(req).success).toBe(true);
  });

  it('rejects empty or oversized model strings', () => {
    expect(ChatCompletionRequestSchema.safeParse({ ...base, model: '' }).success).toBe(false);
    expect(ChatCompletionRequestSchema.safeParse({ ...base, model: 'm'.repeat(201) }).success).toBe(false);
  });

  it('rejects empty messages array', () => {
    expect(ChatCompletionRequestSchema.safeParse({ ...base, messages: [] }).success).toBe(false);
  });

  it('rejects invalid messages (missing role, empty content)', () => {
    expect(ChatCompletionRequestSchema.safeParse({ ...base, messages: [{ role: 'user', content: '' }] }).success).toBe(false);
    expect(ChatCompletionRequestSchema.safeParse({ ...base, messages: [{ content: 'no role' }] as unknown as z.infer<typeof ChatCompletionRequestSchema>['messages'][number] }).success).toBe(false);
    expect(ChatCompletionRequestSchema.safeParse({ ...base, messages: [{ role: 'user' }] as unknown as z.infer<typeof ChatCompletionRequestSchema>['messages'][number] }).success).toBe(false);
  });

  it('accepts assistant content: null + tool_calls (OpenAI tool-call message)', () => {
    expect(
      ChatCompletionRequestSchema.safeParse({
        ...base,
        messages: [
          { role: 'user', content: 'use a tool' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'fn', arguments: '{}' } }] },
        ],
      }).success,
    ).toBe(true);
  });

  it('accepts response_format { type: "json_object" }', () => {
    expect(
      ChatCompletionRequestSchema.safeParse({
        ...base,
        response_format: { type: 'json_object' },
      }).success,
    ).toBe(true);
  });
});

describe('TraceEvent', () => {
  const base: TraceEvent = {
    event_id: 'evt_001',
    trace_id: 'trace_001',
    request_id: 'req_001',
    team_id: 'team_1',
    route_policy: 'cheapest',
    requested_model: 'auto',
    resolved_model: 'llama-3.1-8b-instant',
    provider: 'groq',
    status_code: 200,
    prompt_tokens: 100,
    completion_tokens: 50,
    cost_micro_inr: 8352,
    total_latency_ms: 450.5,
    gateway_overhead_ms: 3.25,
    cache_hit: false,
    fallback_chain: ['groq'],
    chaos_injected: false,
    pii_redacted_count: 0,
    is_shadow: false,
    created_at: '2026-12-25T01:53:00Z',
  };

  it('accepts a complete valid TraceEvent', () => {
    expect(TraceEventSchema.safeParse(base).success).toBe(true);
  });

  it('rejects missing required fields', () => {
    const { created_at, ...rest } = base;
    expect(TraceEventSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects status_code outside HTTP range', () => {
    expect(TraceEventSchema.safeParse({ ...base, status_code: 99 }).success).toBe(false);
    expect(TraceEventSchema.safeParse({ ...base, status_code: 600 }).success).toBe(false);
  });

  it('rejects negative token counts or cost', () => {
    expect(TraceEventSchema.safeParse({ ...base, prompt_tokens: -1 }).success).toBe(false);
    expect(TraceEventSchema.safeParse({ ...base, cost_micro_inr: -1 }).success).toBe(false);
  });
});

describe('RefundDecisionSchema against exported JSON schema (draft 2020-12)', () => {
  it('refundDecisionJsonSchema is valid draft 2020-12 and lists all required keys', () => {
    expect(refundDecisionJsonSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(refundDecisionJsonSchema.type).toBe('object');
    const required = new Set(refundDecisionJsonSchema.required ?? []);
    for (const key of [
      'decision_id',
      'order_id',
      'refund_eligible',
      'reason',
      'amount_micro_inr',
      'created_at',
    ]) {
      expect(required.has(key), `missing required key: ${key}`).toBe(true);
    }
  });

  it('Zod shape keys cover every exported JSON schema required key', () => {
    const zodKeys = new Set(Object.keys(RefundDecisionSchema.shape));
    const jsonKeys = new Set(refundDecisionJsonSchema.required ?? []);
    for (const key of jsonKeys) {
      expect(zodKeys.has(key), `Zod schema missing key: ${key}`).toBe(true);
    }
  });

  it('accepts a valid refund decision and rejects invalid ones', () => {
    const valid = {
      decision_id: 'd_1',
      order_id: 'o_1',
      refund_eligible: true,
      reason: 'late delivery',
      amount_micro_inr: 500000,
      created_at: '2026-12-25T01:53:00Z',
    };
    expect(RefundDecisionSchema.safeParse(valid).success).toBe(true);
    expect(RefundDecisionSchema.safeParse({ ...valid, reason: '' }).success).toBe(false);
    expect(RefundDecisionSchema.safeParse({ ...valid, amount_micro_inr: -1 }).success).toBe(false);
    expect(RefundDecisionSchema.safeParse({ ...valid, refund_eligible: 'yes' as unknown as boolean }).success).toBe(false);
  });

  it('traceEventJsonSchema is valid draft 2020-12 with required keys', () => {
    expect(traceEventJsonSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(traceEventJsonSchema.type).toBe('object');
    expect(Array.isArray(traceEventJsonSchema.required)).toBe(true);
    expect(traceEventJsonSchema.required!.length).toBeGreaterThan(0);
  });

  it('exportSchemas writes both schema files to dist/schemas as parseable JSON', () => {
    exportSchemas();
    const outDir = new URL('./dist/schemas/', new URL('..', import.meta.url));
    const refund = JSON.parse(readFileSync(new URL('./refund-decision.schema.json', outDir), 'utf8'));
    const trace = JSON.parse(readFileSync(new URL('./trace-event.schema.json', outDir), 'utf8'));
    expect(refund.$schema).toContain('draft/2020-12');
    expect(trace.$schema).toContain('draft/2020-12');
    expect(typeof refund.required).toBe('object');
    expect(typeof trace.required).toBe('object');
  });
});

describe('ProvidersConfig (loads config/providers.json)', () => {
  const raw = JSON.parse(readFileSync(new URL('../../../config/providers.json', import.meta.url), 'utf8'));
  const result = ProvidersConfigSchema.safeParse(raw);
  const providers = result.data as ProvidersConfig;

  it('validates against ProvidersConfigSchema', () => {
    expect(result.success, result.success ? '' : JSON.stringify(result.error.flatten())).toBe(true);
  });

  it('nvidia is first (priority === 1), default first-slot selection', () => {
    expect(result.success).toBe(true);
    expect(providers[0].id).toBe('nvidia');
    expect(providers[0].priority).toBe(1);
  });

  it('no retired gemini-1.5-* models remain', () => {
    expect(result.success).toBe(true);
    const gemini = providers.find((p) => p.id === 'gemini');
    expect(gemini).toBeDefined();
    for (const m of gemini!.models) {
      expect(m.id).not.toMatch(/^gemini-1\.5-/);
    }
  });

  it('lists all 7 providers with expected ids', () => {
    expect(result.success).toBe(true);
    expect(providers.map((p) => p.id).sort()).toEqual([
      'gemini',
      'groq',
      'mock-fast',
      'mock-quality',
      'nvidia',
      'openai',
      'openrouter',
    ]);
  });

  it('every provider has priority and valid models', () => {
    expect(result.success).toBe(true);
    for (const p of providers) {
      expect(p.priority).toBeGreaterThan(0);
      expect(p.pricing_note).toContain('92.80');
      expect(p.pricing_note).toContain('2026-12-25');
      expect(p.models.length).toBeGreaterThan(0);
      for (const m of p.models) {
        expect(m.quality_rank).toBeGreaterThanOrEqual(1);
        expect(m.quality_rank).toBeLessThanOrEqual(10);
        expect(m.input_micro_inr_per_1m).toBeGreaterThanOrEqual(0);
        expect(m.output_micro_inr_per_1m).toBeGreaterThanOrEqual(0);
      }
    }
    const real = providers.filter((p) => !p.id.startsWith('mock'));
    const mocks = providers.filter((p) => p.id.startsWith('mock'));
    expect(real.every((p) => p.enabled_by_default === true)).toBe(true);
    expect(mocks.every((p) => p.enabled_by_default === false)).toBe(true);
    expect(real.every((p) => p.allowed_for_shadow === true)).toBe(true);
  });
});

describe('EvalTeamRequestSchema', () => {
  it('accepts empty object {}', () => {
    expect(EvalTeamRequestSchema.safeParse({}).success).toBe(true);
  });

  it('accepts { rpm, budget_inr, blocked_topics }', () => {
    expect(
      EvalTeamRequestSchema.safeParse({ rpm: 60, budget_inr: 100, blocked_topics: ['gambling'] }).success,
    ).toBe(true);
  });

  it('rejects non-positive rpm and negative budget_inr', () => {
    expect(EvalTeamRequestSchema.safeParse({ rpm: 0 }).success).toBe(false);
    expect(EvalTeamRequestSchema.safeParse({ rpm: -1 }).success).toBe(false);
    expect(EvalTeamRequestSchema.safeParse({ budget_inr: -1 }).success).toBe(false);
    expect(EvalTeamRequestSchema.safeParse({ rpm: 1.5 }).success).toBe(false);
  });
});

describe('EvalTeamResponseSchema', () => {
  it('requires non-empty api_key', () => {
    expect(EvalTeamResponseSchema.safeParse({ api_key: 'ak_123' }).success).toBe(true);
    expect(EvalTeamResponseSchema.safeParse({ api_key: '' }).success).toBe(false);
    expect(EvalTeamResponseSchema.safeParse({}).success).toBe(false);
  });
});
