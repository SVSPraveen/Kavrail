import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import { ChatCompletionRequestSchema } from '@tomato/contracts';

const CAPTURE_LIMIT = 50;

interface CapturedEntry {
  id: string;
  created_at: string;
  body: unknown;
  headers: Record<string, string>;
}

function countTokens(text: string): number {
  return text.trim().split(/\s+/).filter((t) => t.length > 0).length || 1;
}

function clampDelay(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), 5000);
}

export function buildMockProviderApp(): FastifyInstance {
  const app = Fastify({ logger: false });

  const captured: CapturedEntry[] = [];
  let seq = 0;

  app.get('/healthz', async () => {
    return { status: 'ok', service: 'mock-provider' };
  });

  app.get('/_debug/captured', async () => {
    return {
      count: captured.length,
      captured: [...captured].reverse(),
    };
  });

  app.delete('/_debug/captured', async () => {
    captured.length = 0;
    return { ok: true };
  });

  app.post(
    '/v1/chat/completions',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = ChatCompletionRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            message: 'Invalid request',
            type: 'invalid_request_error',
            code: '400',
          },
        });
      }

      const { model, messages, stream = false, tools } = parsed.data;

      // Capture every request before fault handling, stripping the
      // authorization header so secrets are never stored.
      const STRIPPED_HEADERS = new Set([
        'authorization',
        'x-api-key',
        'proxy-authorization',
        'cookie',
      ]);
      const rawHeaders = request.headers as Record<
        string,
        string | string[] | undefined
      >;
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(rawHeaders)) {
        if (STRIPPED_HEADERS.has(key.toLowerCase()) || value === undefined)
          continue;
        headers[key] = Array.isArray(value) ? value.join(', ') : value;
      }
      captured.push({
        id: `cap_${++seq}`,
        created_at: new Date().toISOString(),
        body: request.body,
        headers,
      });
      if (captured.length > CAPTURE_LIMIT) captured.shift();

      // Fault-injection headers.
      const mockStatus = request.headers['x-mock-status'] as
        | string
        | undefined;
      const invalidJson = request.headers['x-mock-invalid-json'] === 'true';
      const delayMs = clampDelay(request.headers['x-mock-delay-ms']);

      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      if (mockStatus === '429') {
        return reply.status(429).header('Retry-After', '1').send({
          error: {
            message: 'Rate limited',
            type: 'rate_limit_exceeded',
            code: '429',
          },
        });
      }
      if (mockStatus === '500') {
        return reply.status(500).send({
          error: {
            message: 'Internal server error',
            type: 'internal_server_error',
            code: '500',
          },
        });
      }
      if (mockStatus === '503') {
        return reply.status(503).send({
          error: {
            message: 'Service unavailable',
            type: 'service_unavailable',
            code: '503',
          },
        });
      }
      if (mockStatus === 'timeout') {
        reply.hijack();
        // Keep the connection open (no response) to simulate an upstream
        // timeout. Resolve cleanly on client disconnect so no Promise or
        // listener leaks.
        return new Promise<void>((resolve) => {
          const onClose = () => {
            request.raw.removeListener('close', onClose);
            resolve();
          };
          request.raw.on('close', onClose);
        });
      }
      if (invalidJson) {
        // Return HTTP 200 with a valid OpenAI envelope whose content is
        // deliberately invalid JSON — used by Milestone 4 schema-repair tests.
        return reply.status(200).send({
          id: `chatcmpl_${crypto.randomUUID().replace(/-/g, '')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '{ not valid json' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      }

      const created = Math.floor(Date.now() / 1000);
      const id = `chatcmpl_${crypto.randomUUID().replace(/-/g, '')}`;

      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const lastContent = lastUser ? String(lastUser.content ?? '') : '';
      const wantsTools =
        Array.isArray(tools) &&
        tools.length > 0 &&
        (/tool:/i.test(lastContent) || /order/i.test(lastContent));

      const promptTokens = countTokens(JSON.stringify(messages));

      if (wantsTools) {
        const toolCall = {
          id: `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          type: 'function' as const,
          function: {
            name: 'get_order_status',
            arguments: JSON.stringify({ order_id: 'ORD-1002' }),
          },
        };
        const completionText = 'Looking up order ORD-1002 for you.';
        const completionTokens =
          countTokens(completionText) + countTokens(JSON.stringify(toolCall));
        if (stream) {
          return streamSse(reply, {
            id,
            model,
            created,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: null, tool_calls: [{ ...toolCall, index: 0 }] },
                finish_reason: null,
              },
            ],
          } as Record<string, unknown>, promptTokens, completionTokens);
        }
        return reply.send({
          id,
          object: 'chat.completion',
          created,
          model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: completionText, tool_calls: [toolCall] },
              finish_reason: 'tool_calls',
            },
          ],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens,
          },
        });
      }

      const completionText = `This is a deterministic mock response to: "${lastContent}".`;
      const completionTokens = countTokens(completionText);

      if (stream) {
        return streamSse(reply, {
          id,
          model,
          created,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: completionText },
              finish_reason: null,
            },
          ],
        } as Record<string, unknown>, promptTokens, completionTokens);
      }

      return reply.send({
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: completionText },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      });
    },
  );

  return app;
}

async function streamSse(
  reply: FastifyReply,
  firstChunk: Record<string, unknown>,
  promptTokens: number,
  completionTokens: number,
): Promise<void> {
  reply.hijack();
  const created = firstChunk.created as number;
  const id = firstChunk.id as string;
  const model = firstChunk.model as string;

  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const write = (chunk: Record<string, unknown>): void => {
    reply.raw.write(`data: ${JSON.stringify(chunk)}\n\n`);
  };

  write(firstChunk);

  const usage: Record<string, unknown> = {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
  write(usage);
  reply.raw.write('data: [DONE]\n\n');
  reply.raw.end();
}