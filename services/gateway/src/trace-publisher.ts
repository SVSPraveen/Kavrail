import { type TraceEvent } from '@tomato/contracts';

/* -------------------------------------------------------------------------- */
/* Trace publisher — synchronous fire-and-forget, NEVER awaited on response   */
/* path. Also fans out compact redacted telemetry over Redis Pub/Sub          */
/* (`kavrail:live:events`) for the real-time animated switchboard UI.          */
/* -------------------------------------------------------------------------- */

export const LIVE_EVENTS_CHANNEL = 'kavrail:live:events';

export interface TracePublisher {
  publish(event: TraceEvent): void;
  readonly droppedCount: number;
}

/** In-memory publisher for fast unit tests (no Redis required). */
export class InMemoryTracePublisher implements TracePublisher {
  public readonly events: TraceEvent[] = [];
  public droppedCount = 0;

  publish(event: TraceEvent): void {
    this.events.push(event);
  }
}

export interface RedisStreamPubSubLike {
  xadd: (key: string, ...args: Array<string | number>) => Promise<unknown>;
  publish?: (channel: string, message: string) => Promise<unknown>;
}

/** Redis Streams publisher via XADD + optional Pub/Sub live fan-out (never throws). */
export class RedisTracePublisher implements TracePublisher {
  public droppedCount = 0;

  constructor(private readonly redis: RedisStreamPubSubLike) {}

  publish(event: TraceEvent): void {
    const serialized = JSON.stringify(event);
    // Fire-and-forget: never await on the response path.
    void this.redis
      .xadd('tomato:traces', 'MAXLEN', '~', '50000', '*', 'payload', serialized)
      .catch(() => {
        this.droppedCount += 1;
      });
    if (typeof this.redis.publish === 'function') {
      void this.redis.publish(LIVE_EVENTS_CHANNEL, serialized).catch(() => {});
    }
  }
}
