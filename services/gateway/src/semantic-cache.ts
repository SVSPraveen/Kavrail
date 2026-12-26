import crypto from 'crypto';
import type { Pool } from 'pg';
import type { ChatCompletionRequest } from '@tomato/contracts';

export const GEMINI_EMBEDDING_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings';
export const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';

export interface ResolvedEmbeddingConfig {
  url: string;
  apiKey: string;
  model: string;
  dim: number;
  timeoutMs: number;
}

/**
 * Resolve embedding config cleanly without leaking GEMINI_API_KEY to custom URLs.
 * Falls back to Gemini's OpenAI-compatible gemini-embedding-001 endpoint when
 * EMBEDDING_PROVIDER_URL is unset and GEMINI_API_KEY is present.
 */
export function resolveEmbeddingConfig(env: NodeJS.ProcessEnv): ResolvedEmbeddingConfig | undefined {
  if (env.SEMANTIC_CACHE_ENABLED?.trim().toLowerCase() === 'false') return undefined;
  const dim = Number(env.EMBEDDING_DIM) || 384;
  const timeoutMs = Number(env.EMBEDDING_TIMEOUT_MS) || 2500;
  const explicitUrl = env.EMBEDDING_PROVIDER_URL?.trim();
  const explicitModel = env.EMBEDDING_MODEL?.trim();

  if (explicitUrl) {
    return {
      url: explicitUrl,
      apiKey: env.EMBEDDING_API_KEY?.trim() ?? '',
      model: explicitModel || '@cf/baai/bge-small-en-v1.5',
      dim,
      timeoutMs,
    };
  }
  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    return {
      url: GEMINI_EMBEDDING_URL,
      apiKey: geminiKey,
      model: explicitModel || GEMINI_EMBEDDING_MODEL,
      dim,
      timeoutMs,
    };
  }
  return undefined;
}

export interface Embedder {
  embed(text: string): Promise<number[]>;
}

export interface SemanticCacheStore {
  lookup(teamId: string, scopeHash: string, embedding: number[], threshold: number): Promise<Record<string, unknown> | null>;
  save(teamId: string, scopeHash: string, redactedPrompt: string, responseJson: Record<string, unknown>, embedding: number[], ttlSeconds: number): Promise<void>;
  pruneExpired?(): Promise<number>;
}

export interface CacheScopeInput {
  modelScope: string;
  promptVersion: string | null;
  schemaHash: string | null;
  toolSig: string | null;
  temperatureBucket: string;
  piiMode?: 'redact' | 'off';
  embeddingModel?: string;
}

export function buildCacheScopeHash(input: CacheScopeInput): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(input))
    .digest('hex');
}

export function shouldBypassCache(
  body: ChatCompletionRequest,
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const raw = headers['x-kavrail-cache'] ?? headers['x-tomato-cache'];
  const headerVal = (Array.isArray(raw) ? raw[0] : raw)?.toLowerCase();
  if (headerVal === 'bypass' || headerVal === 'no-cache') return true;
  if (body.tools && body.tools.length > 0) return true;
  if (typeof body.temperature === 'number' && body.temperature > 0.3) return true;
  if (body.response_format?.type === 'json_schema') return true;
  return false;
}

function assertValidEmbedding(vec: number[], dim: number): void {
  if (vec.length !== dim) {
    throw new Error(`Embedding dim mismatch: expected ${dim}, got ${vec.length}`);
  }
  for (const x of vec) {
    if (!Number.isFinite(x)) throw new Error('Embedding contains non-finite float');
  }
}

export function normalizeL2(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i] ?? 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0 || !Number.isFinite(norm)) {
    throw new Error('Embedding vector has zero or non-finite norm');
  }
  return vec.map((v) => v / norm);
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    dot += ai * bi;
    normA += ai * ai;
    normB += bi * bi;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class HttpEmbedder implements Embedder {
  constructor(
    private readonly url: string,
    private readonly apiKey: string,
    public readonly model: string,
    private readonly dim: number,
    private readonly timeoutMs = 2500,
  ) {}

  async embed(text: string): Promise<number[]> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: this.model, input: text, dimensions: this.dim }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`Embedder HTTP ${res.status}`);
    const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    const vec = data.data?.[0]?.embedding;
    if (!Array.isArray(vec)) throw new Error('Embedder returned no vector');
    assertValidEmbedding(vec, this.dim);
    // gemini-embedding-001 returns unnormalized vectors when truncated via MRL (verified norm ~0.4257 at 384d).
    return normalizeL2(vec);
  }
}

interface CacheEntry {
  teamId: string;
  scopeHash: string;
  responseJson: Record<string, unknown>;
  embedding: number[];
  expiresAtMs: number;
  hits: number;
}

export class InMemorySemanticCacheStore implements SemanticCacheStore {
  private readonly entries: CacheEntry[] = [];

  async lookup(
    teamId: string,
    scopeHash: string,
    embedding: number[],
    threshold: number,
  ): Promise<Record<string, unknown> | null> {
    const now = Date.now();
    let best: CacheEntry | null = null;
    let bestSim = threshold;
    for (const e of this.entries) {
      if (e.teamId !== teamId || e.scopeHash !== scopeHash || e.expiresAtMs <= now) continue;
      const sim = cosineSimilarity(embedding, e.embedding);
      if (sim >= bestSim) {
        bestSim = sim;
        best = e;
      }
    }
    if (!best) return null;
    best.hits += 1;
    return best.responseJson;
  }

  async save(
    teamId: string,
    scopeHash: string,
    _redactedPrompt: string,
    responseJson: Record<string, unknown>,
    embedding: number[],
    ttlSeconds: number,
  ): Promise<void> {
    this.entries.push({
      teamId,
      scopeHash,
      responseJson,
      embedding,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
      hits: 0,
    });
    if (this.entries.length > 500) this.entries.shift();
  }

  async pruneExpired(): Promise<number> {
    const now = Date.now();
    const before = this.entries.length;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if ((this.entries[i]?.expiresAtMs ?? 0) <= now) this.entries.splice(i, 1);
    }
    return before - this.entries.length;
  }
}

export class PgSemanticCacheStore implements SemanticCacheStore {
  constructor(private readonly pool: Pool, private readonly dim: number) {}

  async lookup(
    teamId: string,
    scopeHash: string,
    embedding: number[],
    threshold: number,
  ): Promise<Record<string, unknown> | null> {
    assertValidEmbedding(embedding, this.dim);
    const vecLiteral = `[${embedding.join(',')}]`;
    const res = await this.pool.query<{ cache_id: string; response_json: Record<string, unknown> }>(
      `SELECT cache_id, response_json
       FROM semantic_cache
       WHERE team_id = $1 AND cache_scope_hash = $2 AND expires_at > NOW()
         AND (1 - (embedding <=> $3::vector)) >= $4
       ORDER BY embedding <=> $3::vector
       LIMIT 1`,
      [teamId, scopeHash, vecLiteral, threshold],
    );
    const row = res.rows[0];
    if (!row) return null;
    void this.pool
      .query('UPDATE semantic_cache SET hits = hits + 1 WHERE cache_id = $1', [row.cache_id])
      .catch(() => {});
    return row.response_json;
  }

  async save(
    teamId: string,
    scopeHash: string,
    _redactedPrompt: string,
    responseJson: Record<string, unknown>,
    embedding: number[],
    ttlSeconds: number,
  ): Promise<void> {
    assertValidEmbedding(embedding, this.dim);
    const vecLiteral = `[${embedding.join(',')}]`;
    const cacheId = crypto.randomUUID();
    await this.pool.query(
      `INSERT INTO semantic_cache (cache_id, team_id, cache_scope_hash, model, response_json, embedding, expires_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::vector, NOW() + make_interval(secs => $7))
       ON CONFLICT (cache_id) DO NOTHING`,
      [cacheId, teamId, scopeHash, String(responseJson.model ?? 'auto'), JSON.stringify(responseJson), vecLiteral, ttlSeconds],
    );
  }

  async pruneExpired(): Promise<number> {
    const res = await this.pool.query('DELETE FROM semantic_cache WHERE expires_at <= NOW()');
    return res.rowCount ?? 0;
  }
}

export class SemanticCacheService {
  public hits = 0;
  public misses = 0;
  public errors = 0;
  public readonly embeddingModel: string;

  private readonly store: SemanticCacheStore;
  private readonly embedder: Embedder;
  private readonly embeddingDim: number;
  private readonly similarityThreshold: number;
  private readonly ttlSeconds: number;

  constructor(opts: {
    store: SemanticCacheStore;
    embedder: Embedder;
    embeddingModel?: string;
    embeddingDim?: number;
    similarityThreshold?: number;
    ttlSeconds?: number;
  }) {
    this.store = opts.store;
    this.embedder = opts.embedder;
    this.embeddingModel = opts.embeddingModel ?? (opts.embedder instanceof HttpEmbedder ? opts.embedder.model : 'default');
    this.embeddingDim = opts.embeddingDim ?? 384;
    this.similarityThreshold = opts.similarityThreshold ?? 0.92;
    this.ttlSeconds = opts.ttlSeconds ?? 300;
  }

  hitRate(): number {
    const total = this.hits + this.misses;
    return total === 0 ? 0 : this.hits / total;
  }

  async pruneExpired(): Promise<number> {
    if (typeof this.store.pruneExpired !== 'function') return 0;
    try {
      return await this.store.pruneExpired();
    } catch {
      return 0;
    }
  }

  async getWithEmbedding(
    teamId: string,
    scopeHash: string,
    redactedText: string,
  ): Promise<{ hit: Record<string, unknown> | null; embedding?: number[] }> {
    try {
      const vec = await this.embedder.embed(redactedText);
      assertValidEmbedding(vec, this.embeddingDim);
      const hit = await this.store.lookup(teamId, scopeHash, vec, this.similarityThreshold);
      if (hit) {
        this.hits += 1;
        return { hit, embedding: vec };
      }
      this.misses += 1;
      return { hit: null, embedding: vec };
    } catch {
      this.errors += 1;
      return { hit: null };
    }
  }

  async get(
    teamId: string,
    scopeHash: string,
    redactedText: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.getWithEmbedding(teamId, scopeHash, redactedText)).hit;
  }

  async set(
    teamId: string,
    scopeHash: string,
    redactedText: string,
    responseJson: Record<string, unknown>,
    precomputedEmbedding?: number[],
  ): Promise<void> {
    try {
      const vec = precomputedEmbedding ?? (await this.embedder.embed(redactedText));
      assertValidEmbedding(vec, this.embeddingDim);
      await this.store.save(teamId, scopeHash, redactedText, responseJson, vec, this.ttlSeconds);
    } catch {
      this.errors += 1;
    }
  }
}
