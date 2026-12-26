import { z } from 'zod';

// ---------------------------------------------------------------------------
// ChatCompletionRequest (OpenAI-compatible)
// Accepts "auto" and any unknown model string; messages must be non-empty
// with role + non-empty content.
// ---------------------------------------------------------------------------
const ChatMessageSchema = z
  .object({
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string().nullable().optional(),
    name: z.string().optional(),
    tool_call_id: z.string().optional(),
    tool_calls: z.array(z.unknown()).optional(),
  })
  .superRefine((data, ctx) => {
    // OpenAI allows assistant messages with content: null + tool_calls.
    // Only 'user' messages require a non-empty string content.
    if (data.role === 'user' && (typeof data.content !== 'string' || data.content.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.invalid_type,
        expected: 'string',
        received: typeof data.content,
        path: ['content'],
        message: 'user messages require non-empty string content',
      });
    }
  });

export const ChatCompletionRequestSchema = z.object({
  model: z.string().min(1).max(200),
  messages: z.array(ChatMessageSchema).nonempty(),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
  tools: z
    .array(
      z.object({
        type: z.literal('function'),
        function: z.object({
          name: z.string().min(1),
          description: z.string().optional(),
          parameters: z.record(z.unknown()).optional(),
        }),
      }),
    )
    .optional(),
  tool_choice: z
    .union([
      z.enum(['none', 'required', 'auto']),
      z.object({ type: z.literal('function'), function: z.object({ name: z.string() }) }),
    ])
    .optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
  response_format: z
    .union([
      z.object({ type: z.literal('text') }),
      z.object({ type: z.literal('json_object') }),
      z.object({
        type: z.literal('json_schema'),
        json_schema: z.object({
          name: z.string().min(1),
          schema: z.record(z.unknown()),
          strict: z.boolean().optional(),
        }),
      }),
    ])
    .optional(),
});
export type ChatCompletionRequest = z.infer<typeof ChatCompletionRequestSchema>;

// ---------------------------------------------------------------------------
// OpenAIErrorEnvelope
// ---------------------------------------------------------------------------
export const OpenAIErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    code: z.string(),
  }),
});
export type OpenAIErrorEnvelope = z.infer<typeof OpenAIErrorEnvelopeSchema>;

// ---------------------------------------------------------------------------
// TraceEvent (emitted to Redis Streams, consumed by trace-worker)
// ---------------------------------------------------------------------------
export const TraceEventSchema = z.object({
  event_id: z.string(),
  trace_id: z.string(),
  parent_trace_id: z.string().optional(),
  request_id: z.string(),
  team_id: z.string(),
  route_policy: z.string(),
  requested_model: z.string(),
  resolved_model: z.string(),
  provider: z.string(),
  status_code: z.number().int().min(100).max(599),
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  cost_micro_inr: z.number().int().nonnegative(),
  total_latency_ms: z.number().nonnegative(),
  gateway_overhead_ms: z.number().nonnegative(),
  cache_hit: z.boolean(),
  fallback_chain: z.array(z.string()),
  chaos_injected: z.boolean(),
  pii_redacted_count: z.number().int().nonnegative(),
  prompt_version: z.string().optional(),
  is_shadow: z.boolean(),
  error_code: z.string().optional(),
  created_at: z.string(),
});
export type TraceEvent = z.infer<typeof TraceEventSchema>;

// ---------------------------------------------------------------------------
// EvalJobEvent
// ---------------------------------------------------------------------------
export const EvalJobEventSchema = z.object({
  event_id: z.string(),
  job_id: z.string(),
  team_id: z.string(),
  provider: z.string(),
  model: z.string(),
  status: z.enum(['queued', 'running', 'completed', 'failed']),
  cost_micro_inr: z.number().int().nonnegative().optional(),
  started_at: z.string().optional(),
  finished_at: z.string().optional(),
});
export type EvalJobEvent = z.infer<typeof EvalJobEventSchema>;

// ---------------------------------------------------------------------------
// EvalTeamRequest
// ---------------------------------------------------------------------------
export const EvalTeamRequestSchema = z.object({
  rpm: z.number().int().positive().optional(),
  budget_inr: z.number().nonnegative().optional(),
  token_budget: z.number().int().nonnegative().nullable().optional(),
  blocked_topics: z.array(z.string()).optional(),
});
export type EvalTeamRequest = z.infer<typeof EvalTeamRequestSchema>;

export const EvalTeamResponseSchema = z.object({ api_key: z.string().min(1) });
export type EvalTeamResponse = z.infer<typeof EvalTeamResponseSchema>;

// ---------------------------------------------------------------------------
// ProvidersConfig (config/providers.json)
// ---------------------------------------------------------------------------
export const ProviderModelSchema = z.object({
  id: z.string(),
  input_micro_inr_per_1m: z.number().int().nonnegative(),
  output_micro_inr_per_1m: z.number().int().nonnegative(),
  quality_rank: z.number().int().min(1).max(10),
  latency_rank_ms: z.number().int().nonnegative(),
  supports_tools: z.boolean(),
  supports_stream: z.boolean(),
});

export const ProviderSchema = z.object({
  id: z.string(),
  base_url: z.string().url(),
  env_key: z.string(),
  enabled_by_default: z.boolean(),
  allowed_for_shadow: z.boolean(),
  priority: z.number().int().positive().default(100),
  pricing_note: z.string(),
  models: z.array(ProviderModelSchema).nonempty(),
});

export const ProvidersConfigSchema = z.array(ProviderSchema);
export type ProvidersConfig = z.infer<typeof ProvidersConfigSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type ProviderModel = z.infer<typeof ProviderModelSchema>;

// ---------------------------------------------------------------------------
// RefundDecision
// ---------------------------------------------------------------------------
export const RefundDecisionSchema = z.object({
  decision_id: z.string(),
  order_id: z.string(),
  refund_eligible: z.boolean(),
  reason: z.string().min(1),
  amount_micro_inr: z.number().int().nonnegative(),
  created_at: z.string(),
});
export type RefundDecision = z.infer<typeof RefundDecisionSchema>;

