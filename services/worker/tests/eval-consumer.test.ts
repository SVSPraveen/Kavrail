import { describe, it, expect } from 'vitest';
import { EVAL_STREAM, EvalJobConsumer, type EvalRepo } from '../src/eval-consumer.js';

describe('EvalJobConsumer', () => {
  it('executes eval matrix, persists completed summary, and acks stream entry', async () => {
    const states: string[] = [];
    let completedSummary: Record<string, unknown> | null = null;
    const acked: string[] = [];
    const repo: EvalRepo = {
      async loadDatasetCases() {
        return [{ id: 'c1', variables: { q: 'hi' }, expected_substring: 'ok' }];
      },
      async loadPromptVersions(_id, _teamId, vs) {
        return vs.map((v) => ({ version: v, template: `v${v}: {{q}}` }));
      },
      async markRunning() { states.push('running'); },
      async markCompleted(_id, summary) { states.push('completed'); completedSummary = summary; },
      async markFailed() { states.push('failed'); },
    };
    const fakeStream = {
      async xgroup() { return 'OK'; },
      async xautoclaim() { return ['0-0', [], []]; },
      async xreadgroup() {
        return [[EVAL_STREAM, [['10-0', ['payload', JSON.stringify({
          eval_run_id: 'eval_1',
          team_id: 't1',
          dataset_id: 'ds_1',
          prompt_id: 'prm_1',
          v_from: 1,
          v_to: 2,
          models: ['m1', 'm2'],
        })]]]]];
      },
      async xadd() { return '11-0'; },
      async xack(_s: string, _g: string, ...ids: string[]) { acked.push(...ids); return ids.length; },
    };
    const fakeFetch = (async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'ok result' } }], usage: { cost_micro_inr: 50 } }),
    })) as unknown as typeof fetch;

    const consumer = new EvalJobConsumer({
      stream: fakeStream,
      repo,
      gatewayUrl: 'http://127.0.0.1:8000',
      apiKey: 'tm_live_k_s',
      fetchImpl: fakeFetch,
    });
    expect(await consumer.processNext()).toBe(1);
    expect(states).toEqual(['running', 'completed']);
    expect(acked).toEqual(['10-0']);
    const cells = (completedSummary as { cells: Array<{ accuracy: number }> } | null)?.cells ?? [];
    expect(cells.length).toBe(4);
    expect(cells.every((c) => c.accuracy === 1)).toBe(true);
  });

  it('marks eval failed cleanly when EVAL_API_KEY is missing', async () => {
    let failedReason = '';
    const repo: EvalRepo = {
      async loadDatasetCases() { return []; },
      async loadPromptVersions() { return []; },
      async markRunning() {},
      async markCompleted() {},
      async markFailed(_id, msg) { failedReason = msg; },
    };
    const fakeStream = {
      async xgroup() { return 'OK'; },
      async xautoclaim() { return ['0-0', [], []]; },
      async xreadgroup() {
        return [[EVAL_STREAM, [['20-0', ['payload', JSON.stringify({
          eval_run_id: 'eval_2',
          team_id: 't1',
          dataset_id: 'ds_1',
          prompt_id: 'prm_1',
          v_from: 1,
          v_to: 2,
          models: ['m1'],
        })]]]]];
      },
      async xadd() { return '21-0'; },
      async xack() { return 1; },
    };
    const consumer = new EvalJobConsumer({
      stream: fakeStream,
      repo,
      gatewayUrl: 'http://127.0.0.1:8000',
      apiKey: '',
    });
    await consumer.processNext();
    expect(failedReason).toContain('EVAL_API_KEY');
  });
});
