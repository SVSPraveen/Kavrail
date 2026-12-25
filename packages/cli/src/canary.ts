/**
 * Deterministic canary-leak self-test for Kavrail CLI runtime seatbelt.
 * Exits non-zero if ANY synthetic canary secret/PII survives scrubbing.
 * Apache-2.0 · Copyright 2026 SVS Praveen
 */
import { isValidLuhn, isValidVerhoeff, MicroBudgetCap, ReversibleVault } from './guards.js';
import { AnthropicSseRedactor, OpenAiSseRedactor, SseEventStream } from './sse-redact.js';

export interface CanaryCheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface CanaryReport {
  passed: number;
  total: number;
  failures: CanaryCheckResult[];
  results: CanaryCheckResult[];
}

function splitIntoChunks(input: string, size: number): Buffer[] {
  const buf = Buffer.from(input, 'utf8');
  const out: Buffer[] = [];
  for (let i = 0; i < buf.length; i += size) {
    out.push(buf.subarray(i, i + size));
  }
  return out;
}

export function runCanarySelfTest(): CanaryReport {
  const results: CanaryCheckResult[] = [];
  const add = (name: string, passed: boolean, detail: string): void => {
    results.push({ name, passed, detail });
  };

  // Synthetic non-real canary credentials constructed at runtime so secret scanners never false-flag source.
  const fakeNv = `nvapi-${'CANARY0123456789ABCDEF'}`;
  const fakeGsk = `gsk_${'CANARY0123456789ABCDEF'}`;
  const fakeGhp = `ghp_${'CANARY0123456789ABCDEF'}`;
  const fakePat = `github_pat_${'CANARY0123456789ABCDEF'}`;
  const fakeDb = `postgres://canaryuser:canarypass@db.example.local:5432/app`;
  const fakeAadhaar = '2341 2341 2346'; // valid Verhoeff test fixture
  const fakeOrderId = '900012345678'; // 12-digit order ID failing Verhoeff

  // 1. Raw multi-provider secret scrubbing
  {
    const v = new ReversibleVault();
    const text = `${fakeNv} ${fakeGsk} ${fakeGhp} ${fakePat} ${fakeDb}`;
    const r = v.scrub(text);
    const leaked = [fakeNv, fakeGsk, fakeGhp, fakePat, 'canarypass'].some((s) => r.redacted.includes(s));
    add('raw_secrets_scrubbed', !leaked && r.swappedCount >= 5, `swapped=${r.swappedCount}`);
  }

  // 2. NFKC + zero-width obfuscation
  {
    const v = new ReversibleVault();
    const obfuscated = `ｎｖａｐｉ-\u200B${'CANARY0123456789ABCDEF'}`;
    const r = v.scrub(obfuscated);
    add('nfkc_zero_width_obfuscation', !r.redacted.includes('CANARY0123456789ABCDEF'), `swapped=${r.swappedCount}`);
  }

  // 3. URL-encoded secret
  {
    const v = new ReversibleVault();
    const encoded = encodeURIComponent(fakeDb);
    const r = v.scrub(`url=${encoded}`);
    add('url_encoded_secret', !r.redacted.includes(encoded) && r.obfuscatedCount >= 1, `obfuscated=${r.obfuscatedCount}`);
  }

  // 4. JSON-escaped secret
  {
    const v = new ReversibleVault();
    const escaped = `\\u006evapi-${'CANARY0123456789ABCDEF'}`;
    const r = v.scrub(`payload=${escaped}`);
    add('json_escaped_secret', !r.redacted.includes('CANARY0123456789ABCDEF') && r.obfuscatedCount >= 1, `obfuscated=${r.obfuscatedCount}`);
  }

  // 5. Base64-encoded secret
  {
    const v = new ReversibleVault();
    const b64 = Buffer.from(fakeNv, 'utf8').toString('base64');
    const r = v.scrub(`blob ${b64} end`);
    add('base64_encoded_secret', !r.redacted.includes(b64) && r.obfuscatedCount >= 1, `obfuscated=${r.obfuscatedCount}`);
  }

  // 6. Verhoeff Aadhaar vs non-Aadhaar 12-digit order ID
  {
    const v = new ReversibleVault();
    const r = v.scrub(`aadhaar=${fakeAadhaar} order=${fakeOrderId}`);
    const verhoeffOk = isValidVerhoeff(fakeAadhaar.replace(/\D/g, '')) && !isValidVerhoeff(fakeOrderId);
    const keptOrder = r.redacted.includes(fakeOrderId);
    const hidAadhaar = !r.redacted.includes('2341');
    add('verhoeff_aadhaar_precision', verhoeffOk && keptOrder && hidAadhaar, `keptOrder=${keptOrder} hidAadhaar=${hidAadhaar}`);
  }

  // 7. Luhn card check
  {
    const card = '4111 1111 1111 1111';
    const v = new ReversibleVault();
    const r = v.scrub(`card ${card}`);
    add('luhn_card_scrubbed', isValidLuhn(card.replace(/\D/g, '')) && !r.redacted.includes('4111'), `swapped=${r.swappedCount}`);
  }

  // 8. 3-byte split OpenAI SSE (content + reasoning_content + tool_calls)
  {
    const v = new ReversibleVault();
    const sse = new SseEventStream();
    const redactor = new OpenAiSseRedactor(v, false);
    const p1 = fakeNv.slice(0, 10);
    const p2 = fakeNv.slice(10);
    const stream =
      `data: ${JSON.stringify({ id: 'c1', model: 'auto', choices: [{ index: 0, delta: { content: `k=${p1}` }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ id: 'c1', model: 'auto', choices: [{ index: 0, delta: { content: p2, reasoning_content: `r=${p1}` }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ id: 'c1', model: 'auto', choices: [{ index: 0, delta: { reasoning_content: p2, tool_calls: [{ index: 0, id: 't1', function: { name: 'x', arguments: `{"k":"${p1}` } }] }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ id: 'c1', model: 'auto', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: `${p2}"}` } }] }, finish_reason: 'stop' }] })}\n\n` +
      'data: [DONE]\n\n';
    let out = '';
    for (const chunk of splitIntoChunks(stream, 3)) {
      for (const evt of sse.push(chunk)) {
        out += redactor.processEvent(evt).join('');
      }
    }
    for (const evt of sse.flush()) out += redactor.processEvent(evt).join('');
    out += redactor.flushAll().join('');
    add('openai_sse_3byte_split', !out.includes(fakeNv) && !out.includes(p2) && redactor.getTotals().swappedCount >= 3, `swapped=${redactor.getTotals().swappedCount}`);
  }

  // 9. 3-byte split Anthropic SSE (text_delta + input_json_delta)
  {
    const v = new ReversibleVault();
    const sse = new SseEventStream();
    const redactor = new AnthropicSseRedactor(v, false);
    const p1 = fakeGsk.slice(0, 8);
    const p2 = fakeGsk.slice(8);
    const stream =
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p1 } })}\n\n` +
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p2 } })}\n\n` +
      `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n` +
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: `{"k":"${p1}` } })}\n\n` +
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: `${p2}"}` } })}\n\n` +
      `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`;
    let out = '';
    for (const chunk of splitIntoChunks(stream, 3)) {
      for (const evt of sse.push(chunk)) {
        out += redactor.processEvent(evt).join('');
      }
    }
    for (const evt of sse.flush()) out += redactor.processEvent(evt).join('');
    out += redactor.flushAll().join('');
    add('anthropic_sse_3byte_split', !out.includes(fakeGsk) && !out.includes(p2) && redactor.getTotals().swappedCount >= 2, `swapped=${redactor.getTotals().swappedCount}`);
  }

  // 10. Anti-exfiltration untrusted sink denial + strict 0n budget cap
  {
    const v = new ReversibleVault();
    const s = v.scrub(`key ${fakeNv}`);
    const denied = v.restoreForAllowlistedSink(s.redacted, 'shell_curl', new Set(['local_pg']));
    const cap = new MicroBudgetCap(0n);
    const capRes = cap.reserve(0n);
    add('anti_exfil_and_zero_budget', denied.includes('<KV_SEC_') && !denied.includes(fakeNv) && !capRes.ok, `capDenied=${!capRes.ok}`);
  }

  const failures = results.filter((r) => !r.passed);
  return {
    passed: results.length - failures.length,
    total: results.length,
    failures,
    results,
  };
}
