import crypto from 'crypto';

/**
 * Auth layer for the Tomato gateway.
 *
 * Key format: `tm_live_<kid>_<secret>`.
 * API keys are hashed at rest with HMAC-SHA256 + pepper; comparison uses
 * `crypto.timingSafeEqual` with an explicit equal-length guard.
 */

export interface StoredApiKey {
  kid: string;
  keyHmac: string;
  teamId: string;
  revokedAt: Date | null;
  routePolicy?: 'cheapest' | 'fastest' | 'best_quality';
  /** Max requests per 60s window (0 or omitted = unlimited). */
  rpmLimit?: number;
  /** Team budget cap in micro_inr (0 = strictly blocked, undefined = unlimited). */
  budgetMicroInr?: number;
  /** Team token budget cap (0 = strictly blocked, null/undefined = unlimited). */
  tokenBudget?: number | null;
  blockedTopics?: string[];
  piiMode?: 'redact' | 'off';
  shadowEnabled?: boolean;
  shadowProvider?: string;
  shadowSampleRate?: number;
}

export interface KeyStore {
  findByKid(kid: string): Promise<StoredApiKey | null>;
}

export class InMemoryKeyStore implements KeyStore {
  private readonly keys = new Map<string, StoredApiKey>();

  add(key: StoredApiKey): void {
    this.keys.set(key.kid, key);
  }

  async findByKid(kid: string): Promise<StoredApiKey | null> {
    const key = this.keys.get(kid);
    if (!key) return null;
    // Reject revoked keys.
    if (key.revokedAt !== null) return null;
    return { ...key };
  }
}

const KEY_PREFIX = 'tm_live_';

/**
 * Parse a Bearer authorization header strictly.
 * Rejects: missing header, whitespace, non-Bearer scheme, malformed key format.
 */
export function parseBearerKey(
  authHeader: string | undefined,
): { rawKey: string; kid: string; secret: string } | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 2 || parts[0] !== 'Bearer') return null;
  const token = parts[1];
  if (!token || !token.startsWith(KEY_PREFIX)) return null;
  const rest = token.slice(KEY_PREFIX.length);
  const underscoreIdx = rest.indexOf('_');
  if (underscoreIdx <= 0 || underscoreIdx === rest.length - 1) return null;
  const kid = rest.slice(0, underscoreIdx);
  const secret = rest.slice(underscoreIdx + 1);
  if (!kid || !secret) return null;
  return { rawKey: token, kid, secret };
}

/** Hash a raw API key with HMAC-SHA256 + pepper (digest stored at rest). */
export function hashApiKey(rawKey: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(rawKey).digest('hex');
}

/**
 * Compare two hex digests using timingSafeEqual with an explicit
 * equal-length guard (timingSafeEqual throws on length mismatch).
 */
export function compareApiDigests(
  actualHex: string,
  expectedHex: string,
): boolean {
  if (actualHex.length !== expectedHex.length) return false;
  return crypto.timingSafeEqual(
    Buffer.from(actualHex, 'utf8'),
    Buffer.from(expectedHex, 'utf8'),
  );
}

/**
 * Verify a raw API key against a stored HMAC.
 */
export function verifyApiKey(
  rawKey: string,
  stored: StoredApiKey,
  pepper: string,
): boolean {
  const actual = hashApiKey(rawKey, pepper);
  return compareApiDigests(actual, stored.keyHmac);
}

export interface AuthError {
  statusCode: number;
  body: { error: { message: string; type: string; code: string } };
}

/** OpenAI-compatible authentication error envelope. */
export function createAuthError(message: string): AuthError {
  return {
    statusCode: 401,
    body: {
      error: {
        message,
        type: 'authentication_error',
        code: 'invalid_api_key',
      },
    },
  };
}