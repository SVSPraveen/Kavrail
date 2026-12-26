import crypto from 'crypto';
import { Ajv, type ValidateFunction } from 'ajv';

const MAX_SCHEMA_BYTES = 16_384;
const MAX_SCHEMA_DEPTH = 10;
const MAX_COMPILED_SCHEMAS = 128;

// Reject classic ReDoS nested quantifiers like `(a+)+`, `(.*)*`, `(a|aa)+` before Ajv compiles them.
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*{]|\([^)]*\|[^)]*\)[+*{]{1}/;
const compiledCache = new Map<string, ValidateFunction>();

export function extractJsonCandidate(rawContent: string): string {
  const trimmed = rawContent.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced?.[1]?.trim() ?? trimmed;
}

export function checkSchemaSafety(schema: unknown, depth = 0): string | null {
  if (depth > MAX_SCHEMA_DEPTH) return 'Unsafe schema: exceeds maximum nesting depth';
  if (depth === 0) {
    let serialized = '';
    try {
      serialized = JSON.stringify(schema);
    } catch {
      return 'Unsafe schema: not JSON serializable';
    }
    if (serialized.length > MAX_SCHEMA_BYTES) return 'Unsafe schema: exceeds 16KB limit';
  }
  if (!schema || typeof schema !== 'object') return null;
  if (Array.isArray(schema)) {
    for (const item of schema) {
      const err = checkSchemaSafety(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'pattern' && typeof v === 'string') {
      if (v.length > 256 || NESTED_QUANTIFIER_RE.test(v)) {
        return 'Unsafe schema pattern: complex or nested quantifier rejected';
      }
    }
    const err = checkSchemaSafety(v, depth + 1);
    if (err) return err;
  }
  return null;
}

export interface JsonValidationResult {
  ok: boolean;
  error?: string;
  parsed?: unknown;
}

export function validateJsonAgainstSchema(
  rawContent: string,
  schema: Record<string, unknown>,
): JsonValidationResult {
  const safetyError = checkSchemaSafety(schema);
  if (safetyError) return { ok: false, error: safetyError };

  const candidate = extractJsonCandidate(rawContent);
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  try {
    const key = crypto.createHash('sha256').update(JSON.stringify(schema)).digest('hex');
    let validate = compiledCache.get(key);
    if (!validate) {
      const ajv = new Ajv({ allErrors: false, strict: false });
      validate = ajv.compile(schema);
      compiledCache.set(key, validate);
      while (compiledCache.size > MAX_COMPILED_SCHEMAS) {
        const oldest = compiledCache.keys().next().value;
        if (oldest === undefined) break;
        compiledCache.delete(oldest);
      }
    }
    if (validate(parsed)) return { ok: true, parsed };
    const msg = (validate.errors ?? [])
      .slice(0, 5)
      .map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`.trim())
      .join('; ')
      .slice(0, 400);
    return { ok: false, error: msg || 'Schema validation failed' };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid schema: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
