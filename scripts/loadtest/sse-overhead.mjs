/**
 * G2 Load Test: 50 concurrent SSE streams against Kavrail gateway using an
 * ephemeral local mock upstream so gateway overhead p95 (excluding provider
 * sleep) is measured honestly with zero fabricated numbers!
 * Usage: node scripts/loadtest/sse-overhead.mjs
 */
import http from 'http';
import { performance } from 'perf_hooks';
import { buildGatewayApp } from '../../services/gateway/dist/app.js';
import { InMemoryKeyStore, hashApiKey } from '../../services/gateway/dist/auth.js';
import { CircuitBreaker } from '../../services/gateway/dist/circuit-breaker.js';
import { Router } from '../../services/gateway/dist/router.js';
import { InMemoryLedger } from '../../services/gateway/dist/ledger.js';
import { InMemoryTracePublisher } from '../../services/gateway/dist/trace-publisher.js';

const CONCURRENCY = Number(process.env.CONCURRENCY) || 50;
const PROVIDER_DELAY_MS = Number(process.env.PROVIDER_DELAY_MS) || 40;
const PEPPER = 'loadtest-pepper-32bytes-00000000';
const KEY = 'tm_live_loadkid_loadsecret';

function p(vals, pct) {
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((pct / 100) * s.length) - 1))] ?? 0;
}

async function main() {
  const mock = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.write('data: {"id":"lt","object":"chat.completion.chunk","model":"mock","choices":[{"index":0,"delta":{"content":"hello world"}}]}\n\n');
      res.write('data: {"id":"lt","object":"chat.completion.chunk","model":"mock","choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    }, PROVIDER_DELAY_MS);
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockUrl = `http://127.0.0.1:${mock.address().port}`;

  const keyStore = new InMemoryKeyStore();
  keyStore.add({ kid: 'loadkid', keyHmac: hashApiKey(KEY, PEPPER), teamId: 'team-lt', revokedAt: null });
  const tracePublisher = new InMemoryTracePublisher();
  const app = buildGatewayApp({
    keyStore,
    apiKeyPepper: PEPPER,
    router: new Router({
      providers: [
        {
          id: 'mock-fast',
          base_url: mockUrl,
          env_key: 'MOCK_PROVIDER_URL',
          enabled_by_default: true,
          allowed_for_shadow: true,
          priority: 1,
          pricing_note: 'loadtest',
          models: [{ id: 'mock-fast-model', input_micro_inr_per_1m: 0, output_micro_inr_per_1m: 0, quality_rank: 5, latency_rank_ms: 10, supports_tools: true, supports_stream: true }],
        },
      ],
      env: { MOCK_PROVIDER_URL: mockUrl },
    }),
    breaker: new CircuitBreaker({ failureThreshold: 5 }),
    enableChaosHeader: true,
    ledger: new InMemoryLedger(),
    tracePublisher,
  });
  const addr = await app.listen({ port: 0, host: '127.0.0.1' });

  const t0 = performance.now();
  const results = await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      const s = performance.now();
      const res = await fetch(`${addr}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: 'benchmark stream' }] }),
      });
      await res.text();
      return { status: res.status, ms: performance.now() - s };
    }),
  );
  const wallMs = performance.now() - t0;
  const ok = results.filter((r) => r.status === 200).length;
  const overheads = tracePublisher.events.map((e) => e.gateway_overhead_ms);
  const totals = results.map((r) => r.ms);

  console.log(JSON.stringify({
    concurrency: CONCURRENCY,
    provider_delay_ms: PROVIDER_DELAY_MS,
    ok,
    failed: CONCURRENCY - ok,
    wall_ms: Number(wallMs.toFixed(2)),
    total_p50_ms: Number(p(totals, 50).toFixed(2)),
    total_p95_ms: Number(p(totals, 95).toFixed(2)),
    gateway_overhead_p50_ms: Number(p(overheads, 50).toFixed(2)),
    gateway_overhead_p95_ms: Number(p(overheads, 95).toFixed(2)),
    pass_under_50ms_p95: p(overheads, 95) < 50,
  }, null, 2));

  await app.close();
  await new Promise((r) => mock.close(() => r()));
  if (ok !== CONCURRENCY || p(overheads, 95) >= 50) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
