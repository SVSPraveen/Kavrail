import { runEvalComparison, type EvalCaseInput } from './eval-runner.js';
import type { StreamClient } from './trace-consumer.js';

export const EVAL_STREAM = 'kavrail:eval-jobs';
export const EVAL_GROUP = 'kavrail-eval-workers';

export interface EvalJobPayload {
  eval_run_id: string;
  team_id: string;
  dataset_id: string;
  prompt_id: string;
  v_from: number;
  v_to: number;
  models: string[];
}

export interface EvalRepo {
  loadDatasetCases(datasetId: string, teamId: string): Promise<EvalCaseInput[]>;
  loadPromptVersions(promptId: string, teamId: string, versions: number[]): Promise<Array<{ version: number; template: string }>>;
  markRunning(evalRunId: string): Promise<void>;
  markCompleted(evalRunId: string, summary: Record<string, unknown>): Promise<void>;
  markFailed(evalRunId: string, errorMessage: string): Promise<void>;
}

function parseFields(raw: unknown): Record<string, string> {
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (let i = 0; i + 1 < raw.length; i += 2) {
      out[String(raw[i])] = String(raw[i + 1]);
    }
    return out;
  }
  if (raw && typeof raw === 'object') return raw as Record<string, string>;
  return {};
}

export class EvalJobConsumer {
  constructor(
    private readonly opts: {
      stream: StreamClient;
      repo: EvalRepo;
      gatewayUrl: string;
      apiKey: string;
      consumer?: string;
      fetchImpl?: typeof fetch;
    },
  ) {}

  async ensureGroup(): Promise<void> {
    try {
      await this.opts.stream.xgroup('CREATE', EVAL_STREAM, EVAL_GROUP, '0', 'MKSTREAM');
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      if (!/BUSYGROUP/.test(msg)) throw err;
    }
  }

  async processNext(): Promise<number> {
    const consumer = this.opts.consumer ?? 'kavrail-eval-worker-1';
    const raw = await this.opts.stream.xreadgroup(
      'GROUP', EVAL_GROUP, consumer,
      'COUNT', 1, 'BLOCK', 1000,
      'STREAMS', EVAL_STREAM, '>',
    );
    if (!Array.isArray(raw) || raw.length === 0) return 0;
    const firstStream = raw[0];
    if (!Array.isArray(firstStream) || !Array.isArray(firstStream[1])) return 0;

    let count = 0;
    for (const entry of firstStream[1]) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const id = String(entry[0]);
      const fields = parseFields(entry[1]);
      count += 1;

      let job: EvalJobPayload;
      try {
        job = JSON.parse(fields.payload ?? '') as EvalJobPayload;
        if (!job.eval_run_id || !job.dataset_id || !job.prompt_id || !Array.isArray(job.models)) {
          throw new Error('invalid eval job payload');
        }
      } catch {
        await this.opts.stream.xack(EVAL_STREAM, EVAL_GROUP, id);
        continue;
      }

      try {
        await this.opts.repo.markRunning(job.eval_run_id);
        if (!this.opts.apiKey) {
          await this.opts.repo.markFailed(job.eval_run_id, 'EVAL_API_KEY not configured on worker');
        } else {
          const [cases, versions] = await Promise.all([
            this.opts.repo.loadDatasetCases(job.dataset_id, job.team_id),
            this.opts.repo.loadPromptVersions(job.prompt_id, job.team_id, [job.v_from, job.v_to]),
          ]);
          const summary = await runEvalComparison({
            gatewayUrl: this.opts.gatewayUrl,
            apiKey: this.opts.apiKey,
            versions,
            models: job.models,
            cases,
            fetchImpl: this.opts.fetchImpl,
          });
          await this.opts.repo.markCompleted(job.eval_run_id, summary);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'eval_run_failed';
        await this.opts.repo.markFailed(job.eval_run_id, msg.slice(0, 300));
      } finally {
        await this.opts.stream.xack(EVAL_STREAM, EVAL_GROUP, id);
      }
    }
    return count;
  }
}
