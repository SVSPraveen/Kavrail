import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { EvalJobConsumer, type EvalRepo } from './eval-consumer.js';
import type { EvalCaseInput } from './eval-runner.js';
import { PgTraceRepository } from './pg-repo.js';
import { TraceConsumer } from './trace-consumer.js';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const PG_URL = process.env.DATABASE_URL || 'postgres://tomato:tomato@localhost:5432/tomato';
const GATEWAY_URL = process.env.KAVRAIL_GATEWAY_URL || process.env.TOMATO_GATEWAY_URL || 'http://caddy:8000';
const EVAL_API_KEY = process.env.EVAL_API_KEY || '';

function createPgEvalRepo(pool: Pool): EvalRepo {
  return {
    async loadDatasetCases(datasetId: string, teamId: string): Promise<EvalCaseInput[]> {
      const res = await pool.query<{ cases_json: EvalCaseInput[] | null }>(
        'SELECT cases_json FROM eval_datasets WHERE dataset_id = $1 AND team_id = $2 LIMIT 1',
        [datasetId, teamId],
      );
      return Array.isArray(res.rows[0]?.cases_json) ? res.rows[0].cases_json : [];
    },
    async loadPromptVersions(promptId: string, teamId: string, versions: number[]) {
      const res = await pool.query<{ version: number; template: string }>(
        `SELECT pv.version, pv.template
         FROM prompt_versions pv
         INNER JOIN prompts p ON p.prompt_id = pv.prompt_id
         WHERE pv.prompt_id = $1 AND p.team_id = $2 AND pv.version = ANY($3::int[])
         ORDER BY pv.version ASC`,
        [promptId, teamId, versions],
      );
      return res.rows;
    },
    async markRunning(evalRunId: string): Promise<void> {
      await pool.query("UPDATE eval_runs SET status = 'running' WHERE eval_run_id = $1", [evalRunId]);
    },
    async markCompleted(evalRunId: string, summary: Record<string, unknown>): Promise<void> {
      await pool.query(
        "UPDATE eval_runs SET status = 'completed', summary_json = $2::jsonb, finished_at = NOW() WHERE eval_run_id = $1",
        [evalRunId, JSON.stringify(summary)],
      );
    },
    async markFailed(evalRunId: string, errorMessage: string): Promise<void> {
      await pool.query(
        "UPDATE eval_runs SET status = 'failed', summary_json = $2::jsonb, finished_at = NOW() WHERE eval_run_id = $1",
        [evalRunId, JSON.stringify({ error: errorMessage })],
      );
    },
  };
}

async function main(): Promise<void> {
  // ioredis v5 auto-connects by default; lazyConnect prevents "already connecting/connected" on .connect().
  const redisTraces = new Redis(REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
  const redisEvals = new Redis(REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
  await Promise.all([redisTraces.connect(), redisEvals.connect()]);

  const pool = new Pool({ connectionString: PG_URL, max: 10 });
  const traceConsumer = new TraceConsumer({
    stream: redisTraces,
    repo: new PgTraceRepository({ pool }),
  });
  const evalConsumer = new EvalJobConsumer({
    stream: redisEvals,
    repo: createPgEvalRepo(pool),
    gatewayUrl: GATEWAY_URL,
    apiKey: EVAL_API_KEY,
  });

  await Promise.all([traceConsumer.ensureGroup(), evalConsumer.ensureGroup()]);

  let running = true;
  const stop = () => {
    running = false;
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  const runTraces = async () => {
    while (running) {
      try {
        await traceConsumer.processBatch();
      } catch (err) {
        console.error('trace consumer batch error:', err);
      }
    }
  };

  const runEvals = async () => {
    while (running) {
      try {
        await evalConsumer.processNext();
      } catch (err) {
        console.error('eval consumer error:', err);
      }
    }
  };

  await Promise.all([runTraces(), runEvals()]);

  await Promise.all([redisTraces.quit(), redisEvals.quit(), pool.end()]);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
