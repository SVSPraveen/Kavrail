import { Pool, type PoolClient } from 'pg';
import { type TraceEvent } from '@tomato/contracts';

export interface PgTraceRepositoryOptions {
  pool: Pool;
}

/**
 * Concrete Postgres trace repository. All SQL is parameterized. Each batch is
 * written in a single BEGIN/COMMIT/ROLLBACK transaction. spend_ledger uses
 * ON CONFLICT DO NOTHING + RETURNING so duplicate replays never double-count
 * teams.spent_micro_inr.
 */
export class PgTraceRepository {
  private readonly pool: Pool;

  constructor({ pool }: PgTraceRepositoryOptions) {
    this.pool = pool;
  }

  async insertBatch(events: TraceEvent[]): Promise<void> {
    if (!events.length) return;

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');

      for (const event of events) {
        // Idempotent trace insert: duplicate event_id replays are ignored.
        await client.query(
          `INSERT INTO traces (
            event_id, trace_id, parent_trace_id, request_id, team_id,
            route_policy, requested_model, resolved_model, provider,
            status_code, prompt_tokens, completion_tokens, cost_micro_inr,
            total_latency_ms, gateway_overhead_ms, cache_hit, fallback_chain,
            chaos_injected, pii_redacted_count, prompt_version, is_shadow,
            error_code, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
          ON CONFLICT (event_id) DO NOTHING`,
          [
            event.event_id, event.trace_id, event.parent_trace_id ?? null,
            event.request_id, event.team_id, event.route_policy,
            event.requested_model, event.resolved_model, event.provider,
            event.status_code, event.prompt_tokens, event.completion_tokens,
            event.cost_micro_inr, event.total_latency_ms,
            event.gateway_overhead_ms, event.cache_hit, event.fallback_chain,
            event.chaos_injected, event.pii_redacted_count,
            event.prompt_version ?? null, event.is_shadow,
            event.error_code ?? null, event.created_at,
          ],
        );

        // Only count spend & tokens for request_ids actually NEW to spend_ledger
        // (RETURNING), so duplicate replays never double-charge teams.
        const totalTokens = event.prompt_tokens + event.completion_tokens;
        const insertLedger = await client.query(
          `INSERT INTO spend_ledger (request_id, team_id, cost_micro_inr, tokens_used, is_shadow)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (request_id) DO NOTHING
           RETURNING request_id`,
          [event.request_id, event.team_id, event.cost_micro_inr, totalTokens, event.is_shadow],
        );

        if ((insertLedger.rowCount ?? 0) > 0 && !event.is_shadow) {
          await client.query(
            `UPDATE teams
             SET spent_micro_inr = spent_micro_inr + $1,
                 tokens_used = tokens_used + $2,
                 updated_at = NOW()
             WHERE team_id = $3`,
            [event.cost_micro_inr, totalTokens, event.team_id],
          );
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
      throw err;
    } finally {
      client.release();
    }
  }
}
