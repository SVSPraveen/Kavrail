/**
 * Chunk-safe UTF-8 SSE event framer + bounded overlap redactor for OpenAI & Anthropic streams.
 * Obeys L-001 (arbitrary TCP split) and L-033 (raw overlap tail, sibling field emission).
 * Apache-2.0 · Copyright 2026 SVS Praveen
 */
import { StringDecoder } from 'string_decoder';
import {
  normalizeText,
  ReversibleVault,
  SECRET_PII_BOUNDARY_PATTERNS,
} from './guards.js';

export class OverlapTextRedactor {
  private buffer = '';
  public swappedCount = 0;
  public obfuscatedCount = 0;

  constructor(
    private readonly vault: ReversibleVault,
    private readonly overlapChars = 512,
  ) {}

  push(chunk: string): string {
    this.buffer += normalizeText(chunk);
    if (this.buffer.length <= this.overlapChars) return '';

    let cut = this.buffer.length - this.overlapChars;

    // Never cut across a non-whitespace token (bounded to overlapChars lookback).
    if (cut > 0 && !/\s/.test(this.buffer[cut - 1] ?? '') && !/\s/.test(this.buffer[cut] ?? '')) {
      let tokenStart = cut;
      while (
        tokenStart > 0 &&
        !/\s/.test(this.buffer[tokenStart - 1] ?? '') &&
        cut - tokenStart < this.overlapChars
      ) {
        tokenStart -= 1;
      }
      if (tokenStart === 0 || /\s/.test(this.buffer[tokenStart - 1] ?? '')) {
        cut = tokenStart;
      }
    }

    // Never cut across a multi-word PII/secret match (e.g. "+91 9876543210" or spaced Aadhaar).
    for (const re of SECRET_PII_BOUNDARY_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(this.buffer)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (start < cut && end > cut) {
          cut = start;
        }
        if (m[0].length === 0) re.lastIndex += 1;
      }
    }

    if (cut <= 0) return '';
    const head = this.buffer.slice(0, cut);
    this.buffer = this.buffer.slice(cut);
    const r = this.vault.scrub(head);
    this.swappedCount += r.swappedCount;
    this.obfuscatedCount += r.obfuscatedCount;
    return r.redacted;
  }

  flush(): string {
    if (!this.buffer) return '';
    const r = this.vault.scrub(this.buffer);
    this.swappedCount += r.swappedCount;
    this.obfuscatedCount += r.obfuscatedCount;
    this.buffer = '';
    return r.redacted;
  }
}

export interface ParsedSseEvent {
  event?: string;
  data: string;
}

/**
 * Splits arbitrary TCP byte chunks into complete SSE events (`\n\n` / `\r\n\r\n`).
 */
export class SseEventStream {
  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';

  push(chunk: Buffer | string): ParsedSseEvent[] {
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    this.buffer += text.replace(/\r\n/g, '\n');
    return this.drain(false);
  }

  flush(): ParsedSseEvent[] {
    this.buffer += this.decoder.end().replace(/\r\n/g, '\n');
    return this.drain(true);
  }

  private drain(final: boolean): ParsedSseEvent[] {
    const events: ParsedSseEvent[] = [];
    while (true) {
      const idx = this.buffer.indexOf('\n\n');
      if (idx === -1) break;
      const rawBlock = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      const parsed = parseSseBlock(rawBlock);
      if (parsed) events.push(parsed);
    }
    if (final && this.buffer.trim()) {
      const parsed = parseSseBlock(this.buffer);
      this.buffer = '';
      if (parsed) events.push(parsed);
    }
    return events;
  }
}

function parseSseBlock(rawBlock: string): ParsedSseEvent | null {
  let eventName: string | undefined;
  const dataLines: string[] = [];
  for (const line of rawBlock.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).replace(/^ /, '');
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  if (dataLines.length === 0) return null;
  return {
    ...(eventName !== undefined ? { event: eventName } : {}),
    data: dataLines.join('\n'),
  };
}

export function formatSseEvent(evt: ParsedSseEvent): string {
  const lines: string[] = [];
  if (evt.event !== undefined) lines.push(`event: ${evt.event}`);
  for (const line of evt.data.split('\n')) {
    lines.push(`data: ${line}`);
  }
  return `${lines.join('\n')}\n\n`;
}

export interface StreamUsage {
  promptTokens: number;
  completionTokens: number;
}

export class OpenAiSseRedactor {
  private readonly contentRedactors = new Map<number, OverlapTextRedactor>();
  private readonly reasoningRedactors = new Map<number, OverlapTextRedactor>();
  private readonly toolArgRedactors = new Map<string, OverlapTextRedactor>();
  private readonly warnMode: boolean;
  private lastId = 'chatcmpl-kavrail';
  private lastModel = 'auto';
  public usage: StreamUsage = { promptTokens: 0, completionTokens: 0 };

  constructor(
    private readonly vault: ReversibleVault,
    warnMode = false,
  ) {
    this.warnMode = warnMode;
  }

  private getContent(idx: number): OverlapTextRedactor {
    let r = this.contentRedactors.get(idx);
    if (!r) {
      r = new OverlapTextRedactor(this.vault, 512);
      this.contentRedactors.set(idx, r);
    }
    return r;
  }

  private getReasoning(idx: number): OverlapTextRedactor {
    let r = this.reasoningRedactors.get(idx);
    if (!r) {
      r = new OverlapTextRedactor(this.vault, 512);
      this.reasoningRedactors.set(idx, r);
    }
    return r;
  }

  private getToolArg(choiceIdx: number, toolIdx: number): OverlapTextRedactor {
    const key = `${choiceIdx}:${toolIdx}`;
    let r = this.toolArgRedactors.get(key);
    if (!r) {
      r = new OverlapTextRedactor(this.vault, 512);
      this.toolArgRedactors.set(key, r);
    }
    return r;
  }

  getTotals(): { swappedCount: number; obfuscatedCount: number } {
    let swappedCount = 0;
    let obfuscatedCount = 0;
    for (const r of [
      ...this.contentRedactors.values(),
      ...this.reasoningRedactors.values(),
      ...this.toolArgRedactors.values(),
    ]) {
      swappedCount += r.swappedCount;
      obfuscatedCount += r.obfuscatedCount;
    }
    return { swappedCount, obfuscatedCount };
  }

  processEvent(evt: ParsedSseEvent): string[] {
    if (evt.data === '[DONE]') {
      return [...this.flushAll(), formatSseEvent({ data: '[DONE]' })];
    }
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(evt.data) as Record<string, unknown>;
    } catch {
      // Non-JSON payload: in enforce mode scrub raw text, in warn mode keep untouched.
      if (this.warnMode) return [formatSseEvent(evt)];
      return [formatSseEvent({ ...evt, data: this.vault.scrub(evt.data).redacted })];
    }

    if (typeof obj.id === 'string') this.lastId = obj.id;
    if (typeof obj.model === 'string') this.lastModel = obj.model;

    const u = obj.usage as Record<string, unknown> | null | undefined;
    if (u && typeof u === 'object') {
      if (typeof u.prompt_tokens === 'number') this.usage.promptTokens = u.prompt_tokens;
      if (typeof u.completion_tokens === 'number') this.usage.completionTokens = u.completion_tokens;
    }

    const choices = obj.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      return [formatSseEvent({ ...evt, data: JSON.stringify(obj) })];
    }

    let shouldEmit = false;
    const nextChoices: unknown[] = [];
    const flushedFrames: string[] = [];
    for (const rawChoice of choices) {
      const choice = rawChoice as Record<string, unknown>;
      const choiceIdx = typeof choice.index === 'number' ? choice.index : 0;
      const delta = (choice.delta ?? {}) as Record<string, unknown>;
      const nextDelta: Record<string, unknown> = { ...delta };
      let choiceHasContent = false;

      if (typeof delta.content === 'string') {
        const emitted = this.getContent(choiceIdx).push(delta.content);
        if (this.warnMode) {
          choiceHasContent = true;
        } else if (emitted.length > 0) {
          nextDelta.content = emitted;
          choiceHasContent = true;
        } else {
          delete nextDelta.content;
        }
      }

      if (typeof delta.reasoning_content === 'string') {
        const emitted = this.getReasoning(choiceIdx).push(delta.reasoning_content);
        if (this.warnMode) {
          choiceHasContent = true;
        } else if (emitted.length > 0) {
          nextDelta.reasoning_content = emitted;
          choiceHasContent = true;
        } else {
          delete nextDelta.reasoning_content;
        }
      }

      if (Array.isArray(delta.tool_calls)) {
        const nextToolCalls: unknown[] = [];
        for (const rawTc of delta.tool_calls) {
          const tc = rawTc as Record<string, unknown>;
          const toolIdx = typeof tc.index === 'number' ? tc.index : 0;
          const fn = tc.function as Record<string, unknown> | undefined;
          if (fn && typeof fn.arguments === 'string') {
            const emitted = this.getToolArg(choiceIdx, toolIdx).push(fn.arguments);
            if (this.warnMode) {
              nextToolCalls.push(tc);
              choiceHasContent = true;
            } else if (emitted.length > 0) {
              nextToolCalls.push({ ...tc, function: { ...fn, arguments: emitted } });
              choiceHasContent = true;
            } else if (tc.id || fn.name) {
              nextToolCalls.push({ ...tc, function: { ...fn, arguments: '' } });
              choiceHasContent = true;
            }
          } else {
            nextToolCalls.push(tc);
            choiceHasContent = true;
          }
        }
        if (nextToolCalls.length > 0) nextDelta.tool_calls = nextToolCalls;
        else delete nextDelta.tool_calls;
      }

      // Preserve role / finish_reason / non-empty delta fields.
      if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
        // Flush buffers for this choice BEFORE emitting the finish chunk (do NOT drop sibling choices).
        flushedFrames.push(...this.flushChoice(choiceIdx));
        choiceHasContent = true;
      }
      if (delta.role !== undefined) choiceHasContent = true;

      if (choiceHasContent) shouldEmit = true;
      nextChoices.push({ ...choice, delta: nextDelta });
    }

    if (this.warnMode) {
      return [formatSseEvent(evt)];
    }
    if (!shouldEmit && flushedFrames.length === 0) return [];
    return [
      ...flushedFrames,
      ...(shouldEmit ? [formatSseEvent({ ...evt, data: JSON.stringify({ ...obj, choices: nextChoices }) })] : []),
    ];
  }

  private flushChoice(choiceIdx: number): string[] {
    if (this.warnMode) return [];
    const frames: string[] = [];
    const cRedactor = this.contentRedactors.get(choiceIdx);
    const rRedactor = this.reasoningRedactors.get(choiceIdx);
    const cTail = cRedactor?.flush() ?? '';
    const rTail = rRedactor?.flush() ?? '';
    if (cTail || rTail) {
      const delta: Record<string, unknown> = {};
      if (cTail) delta.content = cTail;
      if (rTail) delta.reasoning_content = rTail;
      frames.push(
        formatSseEvent({
          data: JSON.stringify({
            id: this.lastId,
            object: 'chat.completion.chunk',
            model: this.lastModel,
            choices: [{ index: choiceIdx, delta, finish_reason: null }],
          }),
        }),
      );
    }
    const prefix = `${choiceIdx}:`;
    for (const [key, redactor] of this.toolArgRedactors) {
      if (!key.startsWith(prefix)) continue;
      const tail = redactor.flush();
      if (!tail) continue;
      const toolIdx = Number(key.slice(prefix.length));
      frames.push(
        formatSseEvent({
          data: JSON.stringify({
            id: this.lastId,
            object: 'chat.completion.chunk',
            model: this.lastModel,
            choices: [
              {
                index: choiceIdx,
                delta: { tool_calls: [{ index: toolIdx, function: { arguments: tail } }] },
                finish_reason: null,
              },
            ],
          }),
        }),
      );
    }
    return frames;
  }

  flushAll(): string[] {
    if (this.warnMode) {
      for (const r of [
        ...this.contentRedactors.values(),
        ...this.reasoningRedactors.values(),
        ...this.toolArgRedactors.values(),
      ]) {
        r.flush();
      }
      return [];
    }
    const idxs = new Set<number>([
      ...this.contentRedactors.keys(),
      ...this.reasoningRedactors.keys(),
      ...[...this.toolArgRedactors.keys()].map((k) => Number(k.split(':')[0] ?? 0)),
    ]);
    const out: string[] = [];
    for (const idx of idxs) {
      out.push(...this.flushChoice(idx));
    }
    return out;
  }
}

export class AnthropicSseRedactor {
  private readonly textRedactors = new Map<number, OverlapTextRedactor>();
  private readonly jsonRedactors = new Map<number, OverlapTextRedactor>();
  public usage: StreamUsage = { promptTokens: 0, completionTokens: 0 };

  constructor(
    private readonly vault: ReversibleVault,
    private readonly warnMode = false,
  ) {}

  private getText(idx: number): OverlapTextRedactor {
    let r = this.textRedactors.get(idx);
    if (!r) {
      r = new OverlapTextRedactor(this.vault, 512);
      this.textRedactors.set(idx, r);
    }
    return r;
  }

  private getJson(idx: number): OverlapTextRedactor {
    let r = this.jsonRedactors.get(idx);
    if (!r) {
      r = new OverlapTextRedactor(this.vault, 512);
      this.jsonRedactors.set(idx, r);
    }
    return r;
  }

  getTotals(): { swappedCount: number; obfuscatedCount: number } {
    let swappedCount = 0;
    let obfuscatedCount = 0;
    for (const r of [...this.textRedactors.values(), ...this.jsonRedactors.values()]) {
      swappedCount += r.swappedCount;
      obfuscatedCount += r.obfuscatedCount;
    }
    return { swappedCount, obfuscatedCount };
  }

  processEvent(evt: ParsedSseEvent): string[] {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(evt.data) as Record<string, unknown>;
    } catch {
      if (this.warnMode) return [formatSseEvent(evt)];
      return [formatSseEvent({ ...evt, data: this.vault.scrub(evt.data).redacted })];
    }

    const type = typeof obj.type === 'string' ? obj.type : evt.event;
    if (type === 'message_start') {
      const msg = obj.message as Record<string, unknown> | undefined;
      const u = msg?.usage as Record<string, unknown> | undefined;
      if (u && typeof u.input_tokens === 'number') this.usage.promptTokens = u.input_tokens;
      return [formatSseEvent(evt)];
    }
    if (type === 'message_delta') {
      const u = obj.usage as Record<string, unknown> | undefined;
      if (u && typeof u.output_tokens === 'number') this.usage.completionTokens = u.output_tokens;
      return [formatSseEvent(evt)];
    }
    if (type === 'content_block_stop') {
      const idx = typeof obj.index === 'number' ? obj.index : 0;
      const flushed = this.flushBlock(idx);
      return [...flushed, formatSseEvent(evt)];
    }
    if (type === 'message_stop') {
      return [...this.flushAll(), formatSseEvent(evt)];
    }
    if (type === 'content_block_delta') {
      const idx = typeof obj.index === 'number' ? obj.index : 0;
      const delta = obj.delta as Record<string, unknown> | undefined;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
        const emitted = this.getText(idx).push(delta.text);
        if (this.warnMode) return [formatSseEvent(evt)];
        if (!emitted) return [];
        return [
          formatSseEvent({
            event: evt.event ?? 'content_block_delta',
            data: JSON.stringify({ ...obj, delta: { ...delta, text: emitted } }),
          }),
        ];
      }
      if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const emitted = this.getJson(idx).push(delta.partial_json);
        if (this.warnMode) return [formatSseEvent(evt)];
        if (!emitted) return [];
        return [
          formatSseEvent({
            event: evt.event ?? 'content_block_delta',
            data: JSON.stringify({ ...obj, delta: { ...delta, partial_json: emitted } }),
          }),
        ];
      }
    }
    return [formatSseEvent(evt)];
  }

  private flushBlock(idx: number): string[] {
    if (this.warnMode) return [];
    const frames: string[] = [];
    const tTail = this.textRedactors.get(idx)?.flush() ?? '';
    if (tTail) {
      frames.push(
        formatSseEvent({
          event: 'content_block_delta',
          data: JSON.stringify({
            type: 'content_block_delta',
            index: idx,
            delta: { type: 'text_delta', text: tTail },
          }),
        }),
      );
    }
    const jTail = this.jsonRedactors.get(idx)?.flush() ?? '';
    if (jTail) {
      frames.push(
        formatSseEvent({
          event: 'content_block_delta',
          data: JSON.stringify({
            type: 'content_block_delta',
            index: idx,
            delta: { type: 'input_json_delta', partial_json: jTail },
          }),
        }),
      );
    }
    return frames;
  }

  flushAll(): string[] {
    if (this.warnMode) {
      for (const r of [...this.textRedactors.values(), ...this.jsonRedactors.values()]) {
        r.flush();
      }
      return [];
    }
    const idxs = new Set<number>([...this.textRedactors.keys(), ...this.jsonRedactors.keys()]);
    const frames: string[] = [];
    for (const idx of idxs) {
      frames.push(...this.flushBlock(idx));
    }
    return frames;
  }
}
