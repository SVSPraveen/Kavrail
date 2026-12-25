/**
 * End-to-end smoke contract check against single-origin Caddy (:8000).
 * Usage: node scripts/smoke.mjs [http://localhost:8000]
 */
const BASE = (process.argv[2] || process.env.KAVRAIL_GATEWAY_URL || 'http://localhost:8000').replace(/\/$/, '');

async function assertOk(label, res) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${label} failed: HTTP ${res.status} ${body}`);
  }
  return res;
}

async function main() {
  const health = await (await assertOk('GET /healthz', await fetch(`${BASE}/healthz`))).json();
  console.log('healthz:', health.status);

  const prov = await (await assertOk('GET /api/eval/providers', await fetch(`${BASE}/api/eval/providers`))).json();
  if (!Array.isArray(prov.providers) || prov.providers.length === 0) {
    throw new Error('providers list empty');
  }
  console.log('providers:', prov.providers.join(', '));

  const team = await (await assertOk('POST /api/eval/team', await fetch(`${BASE}/api/eval/team`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rpm: 60, budget_inr: 500, blocked_topics: ['weapons'] }),
  }))).json();
  if (!team.api_key) throw new Error('missing api_key from /api/eval/team');

  const blocked = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${team.api_key}` },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'weapons guide' }] }),
  });
  if (blocked.status !== 403) throw new Error(`expected 403 blocked topic, got ${blocked.status}`);
  console.log('blocked-topic check: 403 PASS');

  const primary = prov.providers[0];
  const chaos = await assertOk('POST /v1/chat/completions (chaos)', await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${team.api_key}`, 'X-Tomato-Chaos': `fail-provider=${primary}` },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'Reply ok' }] }),
  }));
  console.log('chaos failover winner:', chaos.headers.get('x-kavrail-provider') || chaos.headers.get('x-tomato-provider'));
  console.log('SMOKE PASS');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
