import { readFileSync } from 'fs';
import {
  ProvidersConfigSchema,
  type ProvidersConfig,
  type ProviderModel,
} from '@tomato/contracts';

export type RoutePolicy = 'cheapest' | 'fastest' | 'best_quality';

export interface RoutingRequest {
  model: string;
  tools?: unknown[];
  stream?: boolean;
}

export interface ResolvedCandidate {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
  inputMicroInrPer1m?: number;
  outputMicroInrPer1m?: number;
  allowedForShadow?: boolean;
}

const MODEL_ENV_MAP: Record<string, string> = {
  nvidia: 'NVIDIA_MODEL',
  gemini: 'GEMINI_MODEL',
  groq: 'GROQ_MODEL',
  openrouter: 'OPENROUTER_MODEL',
};

// Transparently remap known retired/410 model IDs so stale .env files stay live.
const RETIRED_MODEL_REMAP: Record<string, string> = {
  'meta/llama-3.3-70b-instruct': 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
};

const MOCK_PROVIDER_IDS = new Set(['mock-fast', 'mock-quality']);

/**
 * Join /chat/completions cleanly without double-appending /v1 (prevents 404s on
 * NVIDIA, Groq, OpenRouter, and OpenAI while preserving bare mock-provider URLs).
 */
export function buildChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  if (/\/v\d+(?:beta)?(?:\/openai)?$/.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

interface InternalCandidate {
  provider: string;
  priority: number;
  model: ProviderModel;
  baseUrl: string;
  apiKey?: string;
  inputMicroInrPer1m: number;
  outputMicroInrPer1m: number;
  allowedForShadow: boolean;
}

export class Router {
  private readonly providers: ProvidersConfig;
  private readonly env: Record<string, string>;

  constructor({
    providers,
    env = process.env as Record<string, string>,
  }: {
    providers?: ProvidersConfig;
    env?: Record<string, string>;
  } = {}) {
    const raw = providers ?? loadProvidersFromFile();
    const result = ProvidersConfigSchema.safeParse(raw);
    if (!result.success) {
      throw new Error(`Invalid providers config: ${result.error.message}`);
    }
    this.providers = result.data;
    this.env = env;
  }

  /**
   * Resolve an ordered list of provider/model candidates for a request.
   *
   * Exact model match (if any) is placed FIRST, then policy-ordered
   * fallback candidates follow. Unknown model (incl. "auto") uses pure
   * policy order.
   */
  resolveCandidates(
    request: RoutingRequest,
    policy: RoutePolicy = 'cheapest',
    enabledProviderIds?: string[],
  ): ResolvedCandidate[] {
    const { model, tools, stream } = request;
    const enabledIds = new Set(
      enabledProviderIds ??
        this.providers
          .filter((p) => p.enabled_by_default)
          .map((p) => p.id),
    );

    const candidates: InternalCandidate[] = [];
    const seen = new Set<string>();

    for (const provider of this.providers) {
      if (!enabledIds.has(provider.id)) continue;

      let apiKey: string | undefined;
      let baseUrl = provider.base_url;

      // Mock providers: override baseUrl with MOCK_PROVIDER_URL when set.
      // Mock providers do NOT require an API key header and never receive
      // MOCK_PROVIDER_URL as an apiKey (allowlisted mock IDs only -> zero SSRF).
      if (MOCK_PROVIDER_IDS.has(provider.id)) {
        const mockUrl = this.env.MOCK_PROVIDER_URL;
        if (mockUrl) baseUrl = mockUrl;
      } else {
        const envKey = provider.env_key;
        if (envKey) {
          const envValue = this.env[envKey];
          if (envValue) apiKey = envValue;
          if (!apiKey) continue;
        }
      }
      baseUrl = baseUrl.replace(/\/+$/, '');

      // Allowlisted model override from env (e.g. NVIDIA_MODEL, GEMINI_MODEL,
      // GROQ_MODEL, OPENROUTER_MODEL). Prepend/promote the overridden model
      // without overwriting/erasing provider.models[0], keeping all configured
      // provider.models entries deduplicated via `seen`.
      const modelEnvVar = MODEL_ENV_MAP[provider.id];
      const rawOverride =
        modelEnvVar && this.env[modelEnvVar]
          ? this.env[modelEnvVar].trim()
          : undefined;
      const overriddenModelId = rawOverride
        ? (RETIRED_MODEL_REMAP[rawOverride] ?? rawOverride)
        : undefined;

      const modelsToConsider: ProviderModel[] = [];
      if (overriddenModelId) {
        const matched = provider.models.find((m) => m.id === overriddenModelId);
        if (matched) {
          modelsToConsider.push(matched);
        } else if (provider.models[0]) {
          modelsToConsider.push({ ...provider.models[0], id: overriddenModelId });
        }
      }
      modelsToConsider.push(...provider.models);

      for (const m of modelsToConsider) {
        if (!m) continue;
        // Capability filters.
        if (tools?.length && !m.supports_tools) continue;
        if (stream === true && !m.supports_stream) continue;

        // Deduplicate candidates by provider::model.
        const dedupKey = `${provider.id}::${m.id}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        candidates.push({
          provider: provider.id,
          priority: provider.priority ?? 100,
          model: m,
          baseUrl,
          inputMicroInrPer1m: m.input_micro_inr_per_1m,
          outputMicroInrPer1m: m.output_micro_inr_per_1m,
          allowedForShadow: provider.allowed_for_shadow,
          ...(apiKey ? { apiKey } : {}),
        });
      }
    }

    // Exact model match first, then policy-ordered fallbacks.
    const exact = candidates.filter((c) => c.model.id === model);
    const fallbacks = candidates.filter((c) => c.model.id !== model);
    const ordered = sortByPolicy(fallbacks, policy);

    const result: ResolvedCandidate[] = [];
    for (const c of exact) {
      result.push(resolveCandidate(c));
    }
    for (const c of ordered) {
      result.push(resolveCandidate(c));
    }
    return result;
  }
}

function resolveCandidate(c: InternalCandidate): ResolvedCandidate {
  return {
    provider: c.provider,
    model: c.model.id,
    baseUrl: c.baseUrl,
    inputMicroInrPer1m: c.model.input_micro_inr_per_1m,
    outputMicroInrPer1m: c.model.output_micro_inr_per_1m,
    allowedForShadow: c.allowedForShadow,
    ...(c.apiKey ? { apiKey: c.apiKey } : {}),
  };
}

function sortByPolicy(
  candidates: InternalCandidate[],
  policy: RoutePolicy,
): InternalCandidate[] {
  return [...candidates].sort((a, b) => {
    let cmp = 0;
    if (policy === 'cheapest') {
      const aCost =
        a.model.input_micro_inr_per_1m + a.model.output_micro_inr_per_1m;
      const bCost =
        b.model.input_micro_inr_per_1m + b.model.output_micro_inr_per_1m;
      cmp = aCost - bCost;
    } else if (policy === 'fastest') {
      cmp = a.model.latency_rank_ms - b.model.latency_rank_ms;
    } else if (policy === 'best_quality') {
      cmp = b.model.quality_rank - a.model.quality_rank; // DESC
    }
    if (cmp !== 0) return cmp;
    // Tie-break: ascending priority (lower = preferred first).
    return a.priority - b.priority;
  });
}

function loadProvidersFromFile(): ProvidersConfig {
  const raw = JSON.parse(
    readFileSync(
      new URL('../../../config/providers.json', import.meta.url),
      'utf8',
    ),
  );
  return raw as ProvidersConfig;
}