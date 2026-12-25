import { describe, it, expect } from 'vitest';
import { runEvalComparison } from '../src/eval-runner.js';

describe('eval-runner (M6)', () => {
  it('compares prompt v1 vs v2 across 2 models with cache bypass headers', async () => {
    const seenBypass: string[] = [];
    const mockFetch = async (_url: string | URL | Request, init?: RequestInit) => {
      const h = init?.headers as Record<string, string>;
      seenBypass.push(h['X-Kavrail-Cache'] ?? '');
      const body = JSON.parse(String(init?.body ?? '{}')) as { model: string; messages: Array<{ content: string }> };
      const isV2 = body.messages[0]?.content.includes('V2:');
      const content = isV2 ? 'refund approved' : 'please wait';
      return new Response(
        JSON.stringify({ choices: [{ message: { content } }], usage: { cost_micro_inr: body.model === 'm1' ? 100 : 300 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const out = await runEvalComparison({
      gatewayUrl: 'http://localhost:8000',
      apiKey: 'tm_live_eval_fake',
      versions: [
        { version: 1, template: 'V1: {{q}}' },
        { version: 2, template: 'V2: {{q}}' },
      ],
      models: ['m1', 'm2'],
      cases: [{ id: 'c1', variables: { q: 'late order' }, expected_substring: 'refund approved' }],
      fetchImpl: mockFetch as typeof fetch,
    });

    expect(out.cells).toHaveLength(4);
    expect(seenBypass.every((v) => v === 'bypass')).toBe(true);
    expect(out.cells.find((c) => c.version === 1 && c.model === 'm1')?.accuracy).toBe(0);
    expect(out.cells.find((c) => c.version === 2 && c.model === 'm2')?.accuracy).toBe(1);
    expect(out.cells.find((c) => c.version === 2 && c.model === 'm2')?.total_cost_micro_inr).toBe(300);
  });
});
