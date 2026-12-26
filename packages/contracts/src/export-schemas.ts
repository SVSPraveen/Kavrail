import { writeFileSync, mkdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

// Resolve the package root whether this module is loaded from src/ (vitest)
// or dist/ (compiled `node dist/export-schemas.js`).
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMAS_DIR = join(PKG_ROOT, 'dist', 'schemas');

// ---------------------------------------------------------------------------
// JSON Schema draft 2020-12 artifacts (hand-written, zero extra npm deps).
// These mirror the Zod schemas in schemas.ts so other services (e.g. Python
// refund-agent) can validate the same contracts without installing zod.
// ---------------------------------------------------------------------------
export const refundDecisionJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/SVSPraveen/Kavrail/schemas/refund-decision.schema.json',
  title: 'RefundDecision',
  type: 'object',
  additionalProperties: false,
  required: [
    'decision_id',
    'order_id',
    'refund_eligible',
    'reason',
    'amount_micro_inr',
    'created_at',
  ],
  properties: {
    decision_id: { type: 'string' },
    order_id: { type: 'string' },
    refund_eligible: { type: 'boolean' },
    reason: { type: 'string', minLength: 1 },
    amount_micro_inr: { type: 'integer', minimum: 0 },
    created_at: { type: 'string', format: 'date-time' },
  },
} as const;

export const traceEventJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/SVSPraveen/Kavrail/schemas/trace-event.schema.json',
  title: 'TraceEvent',
  type: 'object',
  additionalProperties: false,
  required: [
    'event_id',
    'trace_id',
    'request_id',
    'team_id',
    'route_policy',
    'requested_model',
    'resolved_model',
    'provider',
    'status_code',
    'prompt_tokens',
    'completion_tokens',
    'cost_micro_inr',
    'total_latency_ms',
    'gateway_overhead_ms',
    'cache_hit',
    'fallback_chain',
    'chaos_injected',
    'pii_redacted_count',
    'is_shadow',
    'created_at',
  ],
  properties: {
    event_id: { type: 'string' },
    trace_id: { type: 'string' },
    parent_trace_id: { type: 'string' },
    request_id: { type: 'string' },
    team_id: { type: 'string' },
    route_policy: { type: 'string' },
    requested_model: { type: 'string' },
    resolved_model: { type: 'string' },
    provider: { type: 'string' },
    status_code: { type: 'integer', minimum: 100, maximum: 599 },
    prompt_tokens: { type: 'integer', minimum: 0 },
    completion_tokens: { type: 'integer', minimum: 0 },
    cost_micro_inr: { type: 'integer', minimum: 0 },
    total_latency_ms: { type: 'number', minimum: 0 },
    gateway_overhead_ms: { type: 'number', minimum: 0 },
    cache_hit: { type: 'boolean' },
    fallback_chain: { type: 'array', items: { type: 'string' } },
    chaos_injected: { type: 'boolean' },
    pii_redacted_count: { type: 'integer', minimum: 0 },
    prompt_version: { type: 'string' },
    is_shadow: { type: 'boolean' },
    error_code: { type: 'string' },
    created_at: { type: 'string' },
  },
} as const;

/** Write both JSON Schema files to dist/schemas/. */
export function exportSchemas(): void {
  mkdirSync(SCHEMAS_DIR, { recursive: true });
  writeFileSync(
    join(SCHEMAS_DIR, 'refund-decision.schema.json'),
    JSON.stringify(refundDecisionJsonSchema, null, 2),
  );
  writeFileSync(
    join(SCHEMAS_DIR, 'trace-event.schema.json'),
    JSON.stringify(traceEventJsonSchema, null, 2),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  exportSchemas();
}
