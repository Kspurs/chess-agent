export interface LichessRateLimiter {
  schedule<T>(operation: () => Promise<T>): Promise<T>;
  pauseAfterRateLimit(retryAfter: Date): void;
}

export interface SerialLichessRateLimiterOptions {
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly maxQueueDepth?: number;
}

/**
 * Process-wide serialized queue, matching Lichess's "one request at a time"
 * guidance. Deploy this MVP as one replica; a distributed lease is required
 * before horizontally scaling it.
 */
export class SerialLichessRateLimiter implements LichessRateLimiter {
  readonly #now: () => number;
  readonly #sleep: (milliseconds: number) => Promise<void>;
  readonly #maxQueueDepth: number;
  #tail: Promise<void> = Promise.resolve();
  #pauseUntil = 0;
  #queued = 0;

  constructor(options: SerialLichessRateLimiterOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.#maxQueueDepth = options.maxQueueDepth ?? 1_000;
  }

  async schedule<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#queued >= this.#maxQueueDepth) throw new RateLimitQueueFullError();
    this.#queued += 1;
    const previous = this.#tail;
    let release = (): void => undefined;
    this.#tail = new Promise<void>((resolve) => { release = resolve; });
    await previous.catch(() => undefined);
    try {
      const delay = this.#pauseUntil - this.#now();
      if (delay > 0) await this.#sleep(delay);
      return await operation();
    } finally {
      this.#queued -= 1;
      release();
    }
  }

  pauseAfterRateLimit(retryAfter: Date): void {
    this.#pauseUntil = Math.max(this.#pauseUntil, retryAfter.getTime(), this.#now() + 60_000);
  }
}

export class RateLimitQueueFullError extends Error {
  constructor() {
    super("The Lichess request queue is full; retry later");
    this.name = "RateLimitQueueFullError";
  }
}
