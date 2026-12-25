import { StringDecoder } from 'string_decoder';

export interface SseEvent {
  raw: string;
  data: string;
  isDone: boolean;
  usage?: Record<string, unknown>;
}

/**
 * Chunk-safe SSE event parser.
 *
 * Buffers raw UTF-8 text chunks (StringDecoder so multi-byte chars split
 * across TCP chunks never corrupt), splits on \r\n\r\n or \n\n boundaries,
 * handles multi-line data: lines per the WHATWG SSE spec, ignores comment
 * lines starting with ':'.
 */
export class SseEventParser {
  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';

  /** Feed a raw chunk (Buffer or string) from the upstream response. */
  feed(chunk: Buffer | string): void {
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    this.buffer += text;
  }

  /** Extract and parse all complete SSE events currently buffered. */
  parseEvents(): SseEvent[] {
    const events: SseEvent[] = [];
    while (this.buffer.length > 0) {
      const endIdx = this.indexOfEventBoundary(this.buffer);
      if (endIdx === -1) break;
      const block = this.buffer.slice(0, endIdx);
      const skip = this.boundarySkip(this.buffer, endIdx);
      this.buffer = this.buffer.slice(endIdx + skip);
      const parsed = this.parseBlock(block);
      if (parsed) events.push(parsed);
    }
    return events;
  }

  /** Flush any remaining buffered bytes as a final event (EOF). */
  flush(): SseEvent[] {
    this.buffer += this.decoder.end();
    const remaining = this.buffer.trim();
    this.buffer = '';
    if (!remaining) return [];
    const parsed = this.parseBlock(remaining);
    return parsed ? [parsed] : [];
  }

  private indexOfEventBoundary(text: string): number {
    const doubleNewline = text.indexOf('\n\n');
    const crlfNewline = text.indexOf('\r\n\r\n');
    if (doubleNewline === -1) return crlfNewline;
    if (crlfNewline === -1) return doubleNewline;
    return Math.min(doubleNewline, crlfNewline);
  }

  private boundarySkip(text: string, idx: number): number {
    if (text[idx] === '\r' && text[idx + 1] === '\n') return 4;
    return 2;
  }

  private parseBlock(block: string): SseEvent | null {
    const lines = block.split(/\r?\n/);
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith(':')) continue; // comment line
      if (line.startsWith('data:')) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
      }
    }
    if (dataLines.length === 0) return null;
    const data = dataLines.join('\n');
    const isDone = data.trim() === '[DONE]';
    let usage: Record<string, unknown> | undefined;
    if (!isDone) {
      try {
        const parsed = JSON.parse(data);
        if (
          parsed &&
          typeof parsed === 'object' &&
          'usage' in parsed &&
          parsed.usage !== null &&
          typeof parsed.usage === 'object' &&
          !Array.isArray(parsed.usage)
        ) {
          usage = parsed.usage as Record<string, unknown>;
        }
      } catch {
        // Not valid JSON; keep the raw data string.
      }
    }
    return { raw: block, data, isDone, usage };
  }
}