import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GameId, JobId, SessionId, UserId } from "@chess-agent/shared-types";
import postgres from "postgres";
import { expect, it } from "vitest";
import { FileStateStore } from "./file-store.js";
import { SessionEventStore } from "./index.js";
import { PostgresStore } from "./postgres-store.js";
import { redisClient, redisLimiter } from "./redis.js";

const { TEST_POSTGRES_URL, TEST_REDIS_URL } = process.env;

it.skipIf(!TEST_POSTGRES_URL)("imports JSON once, serializes events and resumes pending reviews", async () => {
  const url = new URL(TEST_POSTGRES_URL!);
  const admin = postgres(url.toString(), { max: 1 });
  const name = "test_" + randomUUID().replaceAll("-", "");
  const dir = await mkdtemp(join(tmpdir(), "chess-import-"));
  const legacy = new FileStateStore(join(dir, "state.json"));
  const user = "player" as UserId;
  const id = "session" as SessionId;
  const events = new SessionEventStore();
  await legacy.set(user, "encrypted");
  await legacy.save(user, { session: { id, mode: "idle" }, history: [] });
  await legacy.savePuzzleProgress({ ratings: { player: 1500 }, attempts: [], recent: {}, streaks: {} });
  await legacy.saveEvent(events.publish(id, "game.completed", { gameId: "game" as GameId, result: "draw" }));
  await legacy.saveReviewJob("pending", user, { id: "pending" as JobId, status: "queued", progress: 0 }, "game" as GameId);
  await legacy.saveReviewJob("older", user, { id: "older" as JobId, status: "running", progress: 0 });
  try {
    await admin`CREATE DATABASE ${admin(name)}`;
    url.pathname = "/" + name;
    const first = new PostgresStore(url.toString());
    const second = new PostgresStore(url.toString());
    try {
      await Promise.all([first.initialize(legacy), second.initialize(legacy)]);
      expect(await first.get(user)).toBe("encrypted");
      expect(await first.load(user, id)).toEqual(await legacy.load(user, id));
      expect(await first.loadPuzzleProgress()).toEqual(await legacy.loadPuzzleProgress());
      expect(await first.pendingReviewJobs()).toEqual(await legacy.pendingReviewJobs());
      await first.delete(user);
      await first.set("other", "new");
      await Promise.all(Array.from({ length: 10 }, () => first.saveEvent(
        events.publish(id, "game.completed", { gameId: "game" as GameId, result: "draw" })
      )));
      await second.initialize(legacy);
      expect(await second.get(user)).toBeUndefined();
      expect(await second.get("other")).toBe("new");
      expect(await legacy.get(user)).toBe("encrypted");
      expect((await second.loadSessionEvents())[id]).toEqual(events.list(id));
    } finally {
      await Promise.all([first.close(), second.close()]);
      await admin`DROP DATABASE ${admin(name)}`;
    }
  } finally {
    await admin.end();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

it.skipIf(!TEST_REDIS_URL)("enforces the shared limit atomically per user and fails closed on disconnect", async () => {
  const redis = redisClient(TEST_REDIS_URL!);
  const user = randomUUID() as UserId;
  const take = redisLimiter(redis, 2);
  try {
    await once(redis, "ready");
    expect((await Promise.all([take(user), take(user), take(user)])).filter(Boolean)).toHaveLength(2);
    expect(await take(randomUUID() as UserId)).toBe(true);
  } finally {
    redis.disconnect();
  }
  await expect(take(user)).rejects.toMatchObject({ status: 503 });
});
