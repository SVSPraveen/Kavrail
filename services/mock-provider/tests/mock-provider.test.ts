import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildMockProviderApp } from '../src/app.js';

let server: Awaited<ReturnType<typeof buildMockProviderApp>>;
let baseUrl: string;

beforeEach(async () => {
  server = buildMockProviderApp();
  const addr = await server.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = addr.startsWith('http') ? addr : `http://${addr}`;
});

afterEach(async () => {
  await server.close();
});

function sseEvents(text: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const block of text.split(/\n\n/)) {
    const line = block.trim();
    if (line.startsWith('data: ')) {
      const payload = line.slice('data: '.length);
      if (payload === '[DONE]') {
        events.push({ done: true });
        continue;
      }
      try {
        events.push(JSON.parse(payload));
      } catch {
        // ignore non-JSON data lines
      }
    }
  }
  return events;
}

describe('mock-provider health', () => {
  it('GET /healthz returns ok', async () => {
    const res = await fetch(`${baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', service: 'mock-provider' });
  });
});

describe('POST /v1/chat/completions (non-stream)', () => {
  it('returns JSON with accurate usage counts', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'mock-fast',
        messages: [{ role: 'user', content: 'hello world' }],
        stream: false,
      }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.object).toBe('chat.completion');
    expect(json.choices[0].message.role).toBe('assistant');
    expect(typeof json.choices[0].message.content).toBe('string');
    expect(json.usage.total_tokens).toBe(
      json.usage.prompt_tokens + json.usage.completion_tokens,
    );
  });

  it('deterministic tool-call reply when tools present and last user message contains order', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'mock-fast',
        messages: [{ role: 'user', content: 'check my order status' }],
        tools: [{ type: 'function', function: { name: 'get_order_status', parameters: {} } }],
        tool_choice: 'required',
        stream: false,
      }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.choices[0].message.tool_calls).toHaveLength(1);
    expect(json.choices[0].message.tool_calls[0].function.name).toBe(
      'get_order_status',
    );
    expect(json.choices[0].finish_reason).toBe('tool_calls');
  });
});

describe('POST /v1/chat/completions (stream: true)', () => {
  it('emits SSE deltas, final usage chunk, and [DONE]', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'mock-fast',
        messages: [{ role: 'user', content: 'stream this please' }],
        stream: true,
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toContain('text/event-stream');
    expect(res.headers.get('cache-control') ?? '').toContain('no-cache');

    const text = await res.text();
    const events = sseEvents(text);

    const deltas = events
      .filter((e) => Array.isArray(e.choices) && (e.choices as unknown[]).length > 0)
      .map((e) => (e.choices as unknown[])[0])
      .filter((d) => typeof (d as Record<string, unknown>).delta === 'object')
      .map((d) => (d as Record<string, unknown>).delta as Record<string, unknown>)
      .filter((d) => typeof d.content === 'string')
      .map((d) => d.content as string);
    expect(deltas.join('')).toContain('stream this please');

    const usageEvents = events.filter(
      (e) => e.usage && (e.choices as unknown[]).length === 0,
    );
    expect(usageEvents.length).toBe(1);
    const usage = usageEvents[0].usage as Record<string, number>;
    expect(usage.total_tokens).toBe(usage.prompt_tokens + usage.completion_tokens);

    expect(events.some((e) => e.done === true)).toBe(true);
  });
});

describe('fault headers', () => {
  it.each(['429', '500', '503'])('returns %s for X-Mock-Status', async (status) => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mock-Status': status,
      },
      body: JSON.stringify({
        model: 'mock-fast',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    expect(res.status).toBe(Number(status));
    const json = await res.json();
    expect(json.error).toBeDefined();
    expect(json.error.code).toBe(status);
  });

  it('X-Mock-Status: timeout hangs until client aborts', async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 150);
    let threw = false;
    try {
      await fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Mock-Status': 'timeout',
        },
        body: JSON.stringify({
          model: 'mock-fast',
          messages: [{ role: 'user', content: 'hi' }],
        }),
        signal: controller.signal,
      });
    } catch {
      threw = true;
    } finally {
      clearTimeout(timeout);
    }
    expect(threw).toBe(true);
  });

  it('X-Mock-Invalid-Json returns HTTP 200 valid envelope with invalid-JSON content', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mock-Invalid-Json': 'true',
      },
      body: JSON.stringify({
        model: 'mock-fast',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.object).toBe('chat.completion');
    expect(json.choices[0].message.content).toBe('{ not valid json');
    // The content string itself is not parseable JSON (schema-repair target).
    expect(() => JSON.parse(json.choices[0].message.content as string)).toThrow();
  });
});

describe('capture ring buffer', () => {
  it('captures requests, caps at 50, strips authorization, DELETE resets', async () => {
    await fetch(`${baseUrl}/_debug/captured`, { method: 'DELETE' });

    const body = { model: 'mock-fast', messages: [{ role: 'user', content: 'capture me' }] };
    for (let i = 0; i < 55; i++) {
      await fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer secret-${i}`,
          'X-Api-Key': `key-${i}`,
          'Proxy-Authorization': `proxy-${i}`,
          Cookie: `cookie-${i}`,
        },
        body: JSON.stringify(body),
      });
    }

    const listRes = await fetch(`${baseUrl}/_debug/captured`);
    const list = (await listRes.json()) as { count: number; captured: unknown[] };
    expect(list.count).toBe(50);
    for (const entry of list.captured) {
      const headers = (entry as Record<string, unknown>).headers as Record<string, string>;
      expect(headers).toBeDefined();
      for (const stripped of ['authorization', 'x-api-key', 'proxy-authorization', 'cookie']) {
        expect(headers).not.toHaveProperty(stripped);
      }
    }

    const delRes = await fetch(`${baseUrl}/_debug/captured`, { method: 'DELETE' });
    expect((await delRes.json()).ok).toBe(true);

    const listRes2 = await fetch(`${baseUrl}/_debug/captured`);
    const list2 = (await listRes2.json()) as { count: number };
    expect(list2.count).toBe(0);
  });
});