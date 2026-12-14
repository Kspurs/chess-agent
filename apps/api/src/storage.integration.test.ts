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
      await first.insertPost({
        id: "post", author: "author", topic: "综合讨论", title: "交流", text: "周末", createdAt: new Date().toISOString(),
        commentCount: 0, comments: [], votes: {}, saves: []
      });
      await Promise.all([first, second].map((store, i) => store.changePost("post", (post) => ({
        ...post!, votes: { ...post!.votes, [i]: 1 }
      }))));
      expect((await first.getPost("post"))?.votes).toEqual({ 0: 1, 1: 1 });
      expect((await second.listPosts())[0]).not.toHaveProperty("comments");
      await second.changePost("post", () => undefined);
      expect(await first.getPost("post")).toBeUndefined();
      await first.insertMeetup({
        details: { id: "meetup", title: "周末", city: "上海", venue: "图书馆", hostName: "棋友", timeControl: "10+0",
          notes: "", kind: "casual", startsAt: "2027-01-01T15:00", capacity: 2 },
        owner: user, sealedContact: "encrypted", cancelled: false, applicants: []
      });
      await Promise.all([first, second].map((store, i) => store.changeMeetup("meetup", (meetup) => ({
        ...meetup!, applicants: [...meetup!.applicants, { user: ("player" + i) as UserId, name: "棋友", ticket: String(i), approved: false }]
      }))));
      expect((await second.listMeetups("2027-01-01T00:00"))[0]?.applicants).toHaveLength(2);
      expect(await first.listMeetups("2027-01-02T00:00")).toEqual([]);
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
