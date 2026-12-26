/**
 * Zero-Docker loopback HTTP proxy for OpenAI (/v1/chat/completions) & Anthropic (/v1/messages).
 * Defaults to warn mode (opt-in enforce). Binds strictly to 127.0.0.1.
 * Apache-2.0 · Copyright 2026 SVS Praveen
 */
import http from 'http';
import type { AddressInfo } from 'net';
import { AuditLogger } from './audit.js';
import { estimateMicroCost, MicroBudgetCap, ReversibleVault } from './guards.js';
import { AnthropicSseRedactor, OpenAiSseRedactor, SseEventStream } from './sse-redact.js';

export type GuardMode = 'warn' | 'enforce';

export interface ProxyOptions {
  upstreamUrl: string;
  port?: number;
  mode?: GuardMode;
  capMicro?: bigint | null;
  auditLogger?: AuditLogger;
  vault?: ReversibleVault;
  maxBodyBytes?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
  onLog?: (line: string) => void;
}

export interface ProxyStats {
  mode: GuardMode;
  upstreamHost: string;
  requests: number;
  warnings: number;
  blocks: number;
  secretsFound: number;
  secretsSwapped: number;
  obfuscatedCaught: number;
  budgetRemainingMicro: string | null;
  budgetSpentMicro: string;
  budgetReservedMicro: string;
}

export interface RunningProxy {
  server: http.Server;
  port: number;
  url: string;
  getStats: () => ProxyStats;
  close: () => Promise<void>;
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.internal',
  'fd00:ec2::254',
  '0.0.0.0',
  '::',
]);

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'te',
  'trailers',
  'upgrade',
  'accept-encoding',
]);

export function validateUpstreamUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid upstream URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Upstream URL must use http: or https:, got ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Upstream URL must not embed credentials');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    BLOCKED_HOSTS.has(hostname) ||
    /^169\.254\./.test(hostname) ||
    /^::ffff:169\.254\./.test(hostname) ||
    /^::ffff:a9fe:/i.test(hostname) ||
    /^fe[89ab][0-9a-f]:/i.test(hostname)
  ) {
    throw new Error(`Upstream host blocked by SSRF guard: ${hostname}`);
  }
  return parsed;
}

export function buildUpstreamEndpoint(upstreamBase: URL, reqPath: string): string {
  const cleanBasePath = upstreamBase.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const cleanReqPath = reqPath.startsWith('/') ? reqPath : `/${reqPath}`;
  return `${upstreamBase.origin}${cleanBasePath}${cleanReqPath}`;
}

function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const hardCap = Math.max(maxBytes * 4, maxBytes + 64 * 1024);
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (settled) {
        if (total > hardCap) req.destroy();
        return;
      }
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.resume();
        reject(Object.assign(new Error('Request body exceeds limit'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function writeJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    ...headers,
  });
  res.end(payload);
}

function buildForwardHeaders(incoming: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (lower.startsWith('x-kavrail-')) continue;
    if (value === undefined) continue;
    out[lower] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

function extractUsageTokens(obj: unknown, isAnthropic: boolean): { promptTokens: number; completionTokens: number } {
  if (!obj || typeof obj !== 'object') return { promptTokens: 0, completionTokens: 0 };
  const usage = (obj as Record<string, unknown>).usage;
  if (!usage || typeof usage !== 'object') return { promptTokens: 0, completionTokens: 0 };
  const u = usage as Record<string, unknown>;
  if (isAnthropic) {
    return {
      promptTokens: typeof u.input_tokens === 'number' ? u.input_tokens : 0,
      completionTokens: typeof u.output_tokens === 'number' ? u.output_tokens : 0,
    };
  }
  return {
    promptTokens: typeof u.prompt_tokens === 'number' ? u.prompt_tokens : 0,
    completionTokens: typeof u.completion_tokens === 'number' ? u.completion_tokens : 0,
  };
}

export async function startProxyServer(opts: ProxyOptions): Promise<RunningProxy> {
  const upstream = validateUpstreamUrl(opts.upstreamUrl);
  const mode: GuardMode = opts.mode ?? 'warn';
  const budget = new MicroBudgetCap(opts.capMicro ?? null);
  const vault = opts.vault ?? new ReversibleVault();
  const audit = opts.auditLogger ?? new AuditLogger();
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxResponseBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const log = opts.onLog ?? ((msg: string) => process.stderr.write(`${msg}\n`));

  const counters = {
    requests: 0,
    warnings: 0,
    blocks: 0,
    secretsFound: 0,
    secretsSwapped: 0,
    obfuscatedCaught: 0,
  };

  const getStats = (): ProxyStats => {
    const rem = budget.remaining();
    return {
      mode,
      upstreamHost: upstream.host,
      requests: counters.requests,
      warnings: counters.warnings,
      blocks: counters.blocks,
      secretsFound: counters.secretsFound,
      secretsSwapped: counters.secretsSwapped,
      obfuscatedCaught: counters.obfuscatedCaught,
      budgetRemainingMicro: rem === null ? null : rem.toString(),
      budgetSpentMicro: budget.spent().toString(),
      budgetReservedMicro: budget.reserved().toString(),
    };
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET' && urlPath === '/healthz') {
      const rem = budget.remaining();
      writeJson(res, 200, {
        status: 'ok',
        service: 'kavrail-cli-proxy',
        mode,
        upstream_host: upstream.host,
        budget_remaining_micro: rem === null ? null : rem.toString(),
      });
      return;
    }

    if (method === 'GET' && urlPath === '/_kavrail/stats') {
      writeJson(res, 200, { ...getStats(), recent_audit: audit.getRecent(50) });
      return;
    }

    const isOpenAi = method === 'POST' && urlPath === '/v1/chat/completions';
    const isAnthropic = method === 'POST' && urlPath === '/v1/messages';
    if (!isOpenAi && !isAnthropic) {
      writeJson(res, 404, { error: { message: `Route not supported by Kavrail proxy: ${method} ${urlPath}`, type: 'not_found' } });
      return;
    }

    counters.requests += 1;
    let rawBody: Buffer;
    try {
      rawBody = await readRequestBody(req, maxBodyBytes);
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode ?? 400;
      writeJson(
        res,
        code,
        { error: { message: code === 413 ? 'Request body too large (max 2MB)' : 'Failed reading request body', type: 'invalid_request_error' } },
        code === 413 ? { connection: 'close' } : {},
      );
      return;
    }

    let parsedBody: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(rawBody.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Body must be a JSON object');
      }
      parsedBody = parsed as Record<string, unknown>;
    } catch {
      writeJson(res, 400, { error: { message: 'Invalid JSON request body', type: 'invalid_request_error' } });
      return;
    }

    // 1. Integer micro-unit budget lease check.
    const maxTokensRaw = parsedBody.max_tokens;
    const maxTokens = typeof maxTokensRaw === 'number' && Number.isFinite(maxTokensRaw) && maxTokensRaw > 0
      ? Math.min(Math.ceil(maxTokensRaw), 32_768)
      : 1024;
    const estPromptTokens = Math.max(1, Math.ceil(rawBody.length / 4));
    const estMicro = estimateMicroCost(estPromptTokens, maxTokens);
    const reserveResult = budget.reserve(estMicro);
    let leaseId: string | undefined = reserveResult.leaseId;
    let action: 'allow' | 'warn' | 'redact' | 'block' = 'allow';

    if (!reserveResult.ok) {
      if (mode === 'enforce') {
        counters.blocks += 1;
        audit.log({ kind: 'budget', action: 'block', reason: 'budget_cap_exceeded', target: urlPath, cost_micro: estMicro.toString() });
        log(`[kavrail] BLOCK budget cap exceeded on ${urlPath} (remaining=${reserveResult.remainingMicro?.toString() ?? '0'})`);
        writeJson(
          res,
          429,
          { error: { message: 'Kavrail session budget cap exceeded', type: 'insufficient_quota', code: 'kavrail_budget_cap' } },
          { 'x-kavrail-mode': mode, 'x-kavrail-action': 'block' },
        );
        return;
      }
      counters.warnings += 1;
      action = 'warn';
      audit.log({ kind: 'budget', action: 'warn', reason: 'budget_cap_exceeded', target: urlPath, cost_micro: estMicro.toString() });
      log(`[kavrail] WARN budget cap would block ${urlPath} (remaining=${reserveResult.remainingMicro?.toString() ?? '0'})`);
    }

    // 2. Scan / scrub secrets & PII using a per-request vault (no unbounded plaintext retention in RAM).
    const scanVault = opts.vault ?? new ReversibleVault();
    const scrubResult = scanVault.scrubDeep(parsedBody);
    let outboundPayload = rawBody.toString('utf8');
    if (scrubResult.swappedCount > 0) {
      counters.secretsFound += scrubResult.swappedCount;
      counters.obfuscatedCaught += scrubResult.obfuscatedCount;
      if (mode === 'enforce') {
        outboundPayload = JSON.stringify(scrubResult.value);
        counters.secretsSwapped += scrubResult.swappedCount;
        action = 'redact';
        audit.log({
          kind: 'http',
          action: 'redact',
          reason: scrubResult.obfuscatedCount > 0 ? 'inbound_secret_obfuscated' : 'inbound_secret_scrubbed',
          target: urlPath,
          count: scrubResult.swappedCount,
        });
      } else {
        counters.warnings += 1;
        action = 'warn';
        audit.log({
          kind: 'http',
          action: 'warn',
          reason: scrubResult.obfuscatedCount > 0 ? 'inbound_secret_obfuscated' : 'inbound_secret_detected',
          target: urlPath,
          count: scrubResult.swappedCount,
        });
        log(`[kavrail] WARN ${scrubResult.swappedCount} secret/PII item(s) in outbound ${urlPath} (use --mode enforce to scrub)`);
      }
    }

    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), timeoutMs);
    const onClientClose = (): void => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on('close', onClientClose);

    const upstreamEndpoint = buildUpstreamEndpoint(upstream, urlPath);
    const fwdHeaders = buildForwardHeaders(req.headers);
    fwdHeaders['content-type'] = 'application/json';
    fwdHeaders['content-length'] = String(Buffer.byteLength(outboundPayload));

    let settledCost = 0n;
    try {
      const upstreamRes = await fetch(upstreamEndpoint, {
        method: 'POST',
        headers: fwdHeaders,
        body: outboundPayload,
        redirect: 'manual',
        signal: abortController.signal,
      });

      const contentType = upstreamRes.headers.get('content-type') ?? 'application/json';
      const isSse = contentType.toLowerCase().includes('text/event-stream');

      if (isSse && upstreamRes.body) {
        const responseHeaders: Record<string, string> = {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
          'x-kavrail-mode': mode,
          'x-kavrail-action': action,
          'x-kavrail-secrets-found': String(scrubResult.swappedCount),
        };
        if (mode === 'enforce') {
          responseHeaders['x-kavrail-secrets-swapped'] = String(scrubResult.swappedCount);
        }
        res.writeHead(upstreamRes.status, responseHeaders);

        const sseStream = new SseEventStream();
        const redactor = isAnthropic
          ? new AnthropicSseRedactor(scanVault, mode === 'warn')
          : new OpenAiSseRedactor(scanVault, mode === 'warn');

        const reader = upstreamRes.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const events = sseStream.push(Buffer.from(value));
            for (const evt of events) {
              for (const frame of redactor.processEvent(evt)) {
                if (!res.writableEnded) res.write(frame);
              }
            }
          }
          for (const evt of sseStream.flush()) {
            for (const frame of redactor.processEvent(evt)) {
              if (!res.writableEnded) res.write(frame);
            }
          }
          for (const frame of redactor.flushAll()) {
            if (!res.writableEnded) res.write(frame);
          }
        } finally {
          reader.releaseLock();
          if (!res.writableEnded) res.end();
        }

        const totals = redactor.getTotals();
        if (totals.swappedCount > 0) {
          counters.secretsFound += totals.swappedCount;
          counters.obfuscatedCaught += totals.obfuscatedCount;
          if (mode === 'enforce') {
            counters.secretsSwapped += totals.swappedCount;
            audit.log({ kind: 'http', action: 'redact', reason: 'sse_egress_redacted', target: urlPath, count: totals.swappedCount });
          } else {
            counters.warnings += 1;
            audit.log({ kind: 'http', action: 'warn', reason: 'sse_egress_secret_detected', target: urlPath, count: totals.swappedCount });
            log(`[kavrail] WARN ${totals.swappedCount} secret/PII item(s) in SSE response on ${urlPath} (use --mode enforce to scrub)`);
          }
        }
        settledCost = estimateMicroCost(
          redactor.usage.promptTokens || estPromptTokens,
          redactor.usage.completionTokens,
        );
        return;
      }

      // Non-streaming JSON or error response (bounded to maxResponseBytes).
      let respText = '';
      if (upstreamRes.body) {
        const reader = upstreamRes.body.getReader();
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxResponseBytes) {
              await reader.cancel();
              writeJson(res, 502, { error: { message: 'Upstream response exceeded 4MB limit', type: 'proxy_error' } });
              return;
            }
            chunks.push(Buffer.from(value));
          }
        } finally {
          reader.releaseLock();
        }
        respText = Buffer.concat(chunks).toString('utf8');
      }

      let outBody = respText;
      let respSecrets = 0;
      let respObfuscated = 0;
      let usageFound = false;

      if (contentType.toLowerCase().includes('application/json') && respText.trim()) {
        try {
          const respJson: unknown = JSON.parse(respText);
          const u = extractUsageTokens(respJson, isAnthropic);
          if (u.promptTokens > 0 || u.completionTokens > 0) {
            settledCost = estimateMicroCost(u.promptTokens, u.completionTokens);
            usageFound = true;
          }
          const respScan = scanVault.scrubDeep(respJson);
          respSecrets = respScan.swappedCount;
          respObfuscated = respScan.obfuscatedCount;
          if (respSecrets > 0 && mode === 'enforce') {
            outBody = JSON.stringify(respScan.value);
            action = 'redact';
          }
        } catch {
          // Non-JSON payload labeled as JSON — scrub as raw text in enforce mode.
          const rawScan = scanVault.scrub(respText);
          respSecrets = rawScan.swappedCount;
          respObfuscated = rawScan.obfuscatedCount;
          if (respSecrets > 0 && mode === 'enforce') {
            outBody = rawScan.redacted;
            action = 'redact';
          }
        }
      } else if (contentType.toLowerCase().startsWith('text/') && respText.trim()) {
        const rawScan = scanVault.scrub(respText);
        respSecrets = rawScan.swappedCount;
        respObfuscated = rawScan.obfuscatedCount;
        if (respSecrets > 0 && mode === 'enforce') {
          outBody = rawScan.redacted;
          action = 'redact';
        }
      }

      if (!usageFound && upstreamRes.ok) {
        settledCost = estimateMicroCost(estPromptTokens, Math.ceil(respText.length / 4));
      }

      if (respSecrets > 0) {
        counters.secretsFound += respSecrets;
        counters.obfuscatedCaught += respObfuscated;
        if (mode === 'enforce') {
          counters.secretsSwapped += respSecrets;
          audit.log({ kind: 'http', action: 'redact', reason: 'response_secret_redacted', target: urlPath, count: respSecrets });
        } else {
          counters.warnings += 1;
          action = 'warn';
          audit.log({ kind: 'http', action: 'warn', reason: 'response_secret_detected', target: urlPath, count: respSecrets });
          log(`[kavrail] WARN ${respSecrets} secret/PII item(s) in response on ${urlPath} (use --mode enforce to scrub)`);
        }
      }

      const headers: Record<string, string> = {
        'content-type': contentType,
        'content-length': String(Buffer.byteLength(outBody)),
        'x-kavrail-mode': mode,
        'x-kavrail-action': action,
        'x-kavrail-secrets-found': String(scrubResult.swappedCount + respSecrets),
      };
      if (mode === 'enforce') {
        headers['x-kavrail-secrets-swapped'] = String(scrubResult.swappedCount + respSecrets);
      }
      res.writeHead(upstreamRes.status, headers);
      res.end(outBody);
    } catch (err) {
      if (!res.writableEnded) {
        const aborted = (err as { name?: string }).name === 'AbortError';
        writeJson(
          res,
          aborted ? 504 : 502,
          { error: { message: aborted ? 'Upstream request aborted or timed out' : 'Upstream request failed', type: 'proxy_error' } },
          { 'x-kavrail-mode': mode, 'x-kavrail-action': action },
        );
      }
    } finally {
      clearTimeout(timer);
      res.off('close', onClientClose);
      if (leaseId !== undefined) {
        budget.settle(leaseId, settledCost);
        leaseId = undefined;
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 4747, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${addr.port}`;

  return {
    server,
    port: addr.port,
    url,
    getStats,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
