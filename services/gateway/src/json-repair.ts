import { Ajv } from 'ajv';

export function extractJsonCandidate(rawContent: string): string {
  const trimmed = rawContent.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced?.[1]?.trim() ?? trimmed;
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
    // Use a per-call Ajv instance so distinct caller schemas reusing the same $id
    // never collide inside a global Ajv registry.
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    if (validate(parsed)) return { ok: true, parsed };
    const msg = (validate.errors ?? [])
      .map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`.trim())
      .join('; ');
    return { ok: false, error: msg || 'Schema validation failed' };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid schema: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
