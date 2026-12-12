import { createHash, randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import type { UserId } from "@chess-agent/shared-types";
import { ApiHttpError } from "./http.js";

export function redisClient(url: string) {
  const client = new Redis(url, {
    connectTimeout: 2000, commandTimeout: 2000, enableOfflineQueue: false,
    maxRetriesPerRequest: 1, retryStrategy: (attempt) => Math.min(attempt * 500, 5000)
  });
  client.on("error", () => { /* Availability is reported by the monitor. */ });
  return client;
}

// Keep the same sliding one-minute window as the in-process limiter.
const take = `
  local now = redis.call("TIME")
  local ms = now[1] * 1000 + math.floor(now[2] / 1000)
  redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ms - 60000)
  if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[1]) then return 0 end
  redis.call("ZADD", KEYS[1], ms, ARGV[2])
  redis.call("PEXPIRE", KEYS[1], 60000)
  return 1
`;

export function redisLimiter(client: Redis, limit = 30) {
  return async (user: UserId) => {
    const key = "chess:coach:limit:" + createHash("sha256").update(user).digest("hex");
    try {
      return await client.eval(take, 1, key, limit, randomUUID()) === 1;
    } catch {
      throw new ApiHttpError(503, "RATE_LIMIT_UNAVAILABLE", "Coaching is temporarily unavailable");
    }
  };
}
