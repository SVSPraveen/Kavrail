import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';

export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'x-team-id',
  'x-tomato-internal',
  'x-kavrail-internal',
]);

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export type RouteDecision =
  | { target: 'gateway'; path: string }
  | { target: 'control-plane'; path: string }
  | { target: 'refund-agent'; path: string }
  | { target: 'refund-agent-missing' };

export interface EdgeProxyOptions {
  gatewayUrl: string;
  controlPlaneUrl: string;
  refundAgentUrl?: string;
  maxBodyBytes?: number;
}

export function parseEnvBool(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

export function validateOptionalHttpUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid URL protocol "${parsed.protocol}" — only http: and https: are allowed`);
  }
  return trimmed.replace(/\/+$/, '');
}

export function resolveBackendTarget(rawUrl: string, hasRefundAgent: boolean): RouteDecision | null {
  const qIndex = rawUrl.indexOf('?');
  const pathname = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
  const search = qIndex >= 0 ? rawUrl.slice(qIndex) : '';

  if (pathname === '/healthz' || pathname === '/metrics' || pathname.startsWith('/v1/')) {
    return { target: 'gateway', path: rawUrl };
  }
  if (pathname === '/api/agent' || pathname.startsWith('/api/agent/')) {
    if (!hasRefundAgent) return { target: 'refund-agent-missing' };
    const stripped = pathname.slice('/api/agent'.length) || '/';
    return { target: 'refund-agent', path: `${stripped}${search}` };
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return { target: 'control-plane', path: rawUrl };
  }
  return null;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>, extraHeaders?: Record<string, string>): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    ...extraHeaders,
  });
  res.end(payload);
}

function buildUpstreamHeaders(incoming: IncomingHttpHeaders, targetUrl: URL): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = {};
  for (const [key, value] of Object.entries(incoming)) {
    const lower = key.toLowerCase();
    if (STRIPPED_REQUEST_HEADERS.has(lower) || value === undefined) continue;
    out[lower] = value;
  }
  out.host = targetUrl.host;
  return out;
}

function forwardRequest(
  req: IncomingMessage,
  res: ServerResponse,
  baseUrl: string,
  path: string,
  maxBodyBytes: number,
): void {
  const target = new URL(path, `${baseUrl}/`);
  const transport = target.protocol === 'https:' ? https : http;

  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBodyBytes) {
    // Drain briefly before responding 413 so HTTP clients don't hit UND_ERR_SOCKET (L-034).
    let drained = 0;
    req.on('data', (chunk: Buffer) => {
      drained += chunk.length;
      if (drained > maxBodyBytes * 4) req.destroy();
    });
    req.resume();
    sendJson(res, 413, { error: 'request body too large' }, { Connection: 'close' });
    return;
  }

  let finished = false;
  const proxyReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers: buildUpstreamHeaders(req.headers, target),
    },
    (proxyRes) => {
      const headers: http.OutgoingHttpHeaders = { ...proxyRes.headers, ...SECURITY_HEADERS };
      const contentType = String(proxyRes.headers['content-type'] ?? '');
      if (contentType.includes('text/event-stream')) {
        headers['Cache-Control'] = 'no-cache, no-transform';
        headers['X-Accel-Buffering'] = 'no';
      }
      res.writeHead(proxyRes.statusCode ?? 502, headers);
      if (contentType.includes('text/event-stream')) {
        res.flushHeaders();
      }
      proxyRes.on('error', () => {
        if (!res.writableEnded) res.destroy();
      });
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('error', () => {
    if (finished) return;
    finished = true;
    sendJson(res, 502, { error: 'upstream unavailable' });
  });

  // Abort upstream request immediately when the client disconnects (L-006).
  res.on('close', () => {
    if (!res.writableEnded) {
      finished = true;
      proxyReq.destroy();
    }
  });

  let received = 0;
  let exceeded = false;
  req.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received > maxBodyBytes) {
      if (!exceeded) {
        exceeded = true;
        finished = true;
        proxyReq.destroy();
        sendJson(res, 413, { error: 'request body too large' }, { Connection: 'close' });
      }
      if (received > maxBodyBytes * 4) req.destroy();
      return;
    }
    if (!exceeded) proxyReq.write(chunk);
  });
  req.on('end', () => {
    if (!exceeded) proxyReq.end();
  });
  req.on('error', () => {
    if (!exceeded) proxyReq.destroy();
  });
}

export function createEdgeProxyServer(options: EdgeProxyOptions): http.Server {
  const gatewayUrl = validateOptionalHttpUrl(options.gatewayUrl);
  const controlPlaneUrl = validateOptionalHttpUrl(options.controlPlaneUrl);
  if (!gatewayUrl || !controlPlaneUrl) {
    throw new Error('gatewayUrl and controlPlaneUrl are required');
  }
  const refundAgentUrl = validateOptionalHttpUrl(options.refundAgentUrl);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return http.createServer((req, res) => {
    const decision = resolveBackendTarget(req.url ?? '/', Boolean(refundAgentUrl));
    if (!decision) {
      sendJson(res, 404, {
        error: 'not_found',
        routes: ['/v1/*', '/api/*', '/healthz', '/metrics'],
      });
      return;
    }
    if (decision.target === 'refund-agent-missing') {
      sendJson(res, 503, {
        error: 'refund-agent is not deployed on this single-service host (use docker compose locally)',
      });
      return;
    }
    const baseUrl =
      decision.target === 'gateway'
        ? gatewayUrl
        : decision.target === 'control-plane'
          ? controlPlaneUrl
          : refundAgentUrl!;
    forwardRequest(req, res, baseUrl, decision.path, maxBodyBytes);
  });
}
