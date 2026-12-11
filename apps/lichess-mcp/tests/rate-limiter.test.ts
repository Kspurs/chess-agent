import { describe, expect, it } from "vitest";
import { SerialLichessRateLimiter } from "../src/lichess/rate-limiter.js";

describe("Lichess rate limiter", () => {
  it("runs only one upstream request at a time", async () => {
    const limiter = new SerialLichessRateLimiter();
    let active = 0;
    let maximum = 0;
    const operation = async (): Promise<void> => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
    };
    await Promise.all([limiter.schedule(operation), limiter.schedule(operation), limiter.schedule(operation)]);
    expect(maximum).toBe(1);
  });

  it("waits at least one minute after a rate limit", async () => {
    let now = 1_000;
    const sleeps: number[] = [];
    const limiter = new SerialLichessRateLimiter({
      now: () => now,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        now += milliseconds;
      }
    });
    limiter.pauseAfterRateLimit(new Date(now + 2_000));
    await limiter.schedule(async () => "ok");
    expect(sleeps).toEqual([60_000]);
  });
});
