/**
 * Bounded fire-and-forget shadow traffic tee (G3).
 * Never blocks or breaks primary responses, never executes tools, zero retries,
 * strictly pre-redacted payload, drop-on-full semaphore.
 */

export class ShadowDispatcher {
  private inFlight = 0;
  public dropped = 0;
  public sent = 0;

  constructor(private readonly maxConcurrent = 8) {}

  dispatch(task: () => Promise<void>): boolean {
    if (this.inFlight >= this.maxConcurrent) {
      this.dropped += 1;
      return false;
    }
    this.inFlight += 1;
    this.sent += 1;
    void task()
      .catch(() => {})
      .finally(() => {
        this.inFlight -= 1;
      });
    return true;
  }
}
