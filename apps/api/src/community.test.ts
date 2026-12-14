import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CommunityFeed, ThreadView, UserId } from "@chess-agent/shared-types";
import { FileStateStore } from "./file-store.js";
import { BrowserSessions } from "./browser-session.js";
import { createApi } from "./index.js";

const path = "/v1/community/posts";
const draft = { title: "伦敦体系", topic: "开局研究", text: "黑格象先走还是后走？" };
let dir: string;
let app: ReturnType<typeof createApi>;
let now: Date;
function open() {
  return createApi({
    authenticate: { authenticate: async (header) => header?.slice(7) as UserId | undefined },
    agent: { run: async () => { throw new Error("unused"); } },
    community: { store: new FileStateStore(join(dir, "state.json")), key: Buffer.alloc(32, 8) },
    now: () => now
  });
}
beforeEach(async () => {
  now = new Date("2027-01-01T00:00:00Z");
  dir = await mkdtemp(join(tmpdir(), "community-"));
  app = open();
});
afterEach(async () => { await app.close(); await rm(dir, { force: true, recursive: true }); });
const headers = (user?: string) => user ? { authorization: "Bearer " + user } : {};
const write = (user: string, payload: object, id?: string) =>
  app.inject({ method: "POST", url: id ? path + "/" + id : path, headers: headers(user), payload });
const list = async (query = "", user?: string) =>
  (await app.inject({ url: path + query, headers: headers(user) })).json<CommunityFeed>();
const read = async (id: string, user?: string) =>
  (await app.inject({ url: path + "/" + id, headers: headers(user) })).json<ThreadView>();

it("keeps separate social identities when browsers share the local chess account", async () => {
  await app.close();
  const key = Buffer.alloc(32, 4);
  app = createApi({
    localSessionToken: "shared", browserSessions: new BrowserSessions(key, false),
    authenticate: { authenticate: async (header) => header === "Bearer shared" ? "shared" as UserId : undefined },
    agent: { run: async () => { throw new Error("unused"); } },
    community: { store: new FileStateStore(join(dir, "state.json")), key }
  });
  async function login(cookie = "") {
    const result = await app.inject({ method: "POST", url: "/v1/session", headers: { cookie }, payload: {} });
    return result.cookies.map((c) => c.name + "=" + c.value).join("; ");
  }
  const alice = await login();
  const bob = await login();
  const created = await app.inject({ method: "POST", url: path, headers: { cookie: alice }, payload: draft });
  expect(created.statusCode).toBe(201);
  const url = path + "/" + created.json().id;
  for (const cookie of [bob, "chess_agent_session=shared"]) {
    expect((await app.inject({ url, headers: { cookie } })).json().mine).toBe(false);
  }
  expect((await app.inject({ url, headers: { cookie: await login(alice) } })).json().mine).toBe(true);
});

it("paginates posts, limits writes per user and recovers after a minute", async () => {
  for (let i = 1; i <= 30; i++) {
    expect((await write("a", { ...draft, title: "帖子 " + i })).statusCode).toBe(201);
  }
  expect((await write("a", draft)).statusCode).toBe(429);
  expect((await write("b", draft)).statusCode).toBe(201);
  const first = await list("?scope=mine", "a");
  const second = await list("?scope=mine&offset=20", "a");
  expect(first.more).toBe(true);
  expect(second.more).toBe(false);
  expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(30);
  now = new Date(now.getTime() + 60000);
  expect((await write("a", draft)).statusCode).toBe(201);
});

it("allows guest reading but requires an owner to publish or delete, and never leaks identity or voters", async () => {
  expect((await write("", draft)).statusCode).toBe(401);
  for (const patch of [{ title: "   " }, { text: "a".repeat(4001) }, { topic: "假版块" }]) {
    expect((await write("player", { ...draft, ...patch })).statusCode).toBe(400);
  }
  const result = await write("wx_private_id", { ...draft, author: "伪造", votes: { me: 50 } });
  expect(result.statusCode).toBe(201);
  expect(result.body).not.toContain("wx_private_id");
  const post = result.json<ThreadView>();
  expect(post).toMatchObject({ mine: true, score: 0, author: expect.stringMatching(/^棋友 /) });
  expect((await write("else", { action: "delete" }, post.id)).statusCode).toBe(403);
  expect((await write("", { action: "comment", text: "hello" }, post.id)).statusCode).toBe(401);
  expect((await list("?scope=mine", "else")).items).toEqual([]);
  expect((await list("?scope=mine", "wx_private_id")).items).toHaveLength(1);
  const guest = await read(post.id);
  expect(guest.mine).toBe(false);
  expect(guest).not.toHaveProperty("votes");
  expect(guest).not.toHaveProperty("saves");
  expect((await write("wx_private_id", { action: "delete" }, post.id)).json()).toEqual({ deleted: true });
  expect((await app.inject(path + "/" + post.id)).statusCode).toBe(404);
});

it("keeps replies attached to deleted comments, validates parents and enforces comment ownership", async () => {
  const { id } = (await write("op", draft)).json<ThreadView>();
  const add = { action: "comment", text: "先出象" };
  const first = (await write("guest", add, id)).json<ThreadView>().comments[0]!;
  expect((await write("op", { ...add, parentId: "missing" }, id)).statusCode).toBe(404);
  const nested = (await write("op", { ...add, text: "为什么？", parentId: first.id }, id)).json<ThreadView>();
  expect(nested.comments[1]).toMatchObject({ depth: 1, replyTo: first.author });
  const vote = { action: "vote", vote: 1, commentId: first.id };
  expect((await write("op", vote, id)).json().comments[0].score).toBe(1);
  expect((await write("op", { action: "delete", commentId: first.id }, id)).statusCode).toBe(403);
  await write("guest", { action: "delete", commentId: first.id }, id);
  const thread = await read(id);
  expect(thread.comments[0]).toMatchObject({ deleted: true, text: "", score: 0 });
  expect(thread.comments[1]).toMatchObject({ replyTo: "已删除", text: "为什么？" });
  expect(thread.commentCount).toBe(1);
  expect((await write("guest", vote, id)).statusCode).toBe(404);
});

it("supports distinct concurrent votes, switching and clearing, private saves, ranking and persistence", async () => {
  const { id } = (await write("a", draft)).json<ThreadView>();
  now = new Date(now.getTime() + 60000);
  await write("b", { ...draft, title: "王兵残局", topic: "战术训练" });
  const up = { action: "vote", vote: 1 };
  await Promise.all(["a", "b", "c", "c"].map((user) => write(user, up, id)));
  expect((await read(id)).score).toBe(3);
  expect((await list()).items[0]?.id).toBe(id);
  expect((await list("?sort=new")).items[0]?.title).toBe("王兵残局");
  expect((await list("?topic=" + encodeURIComponent("开局研究"))).items).toHaveLength(1);
  expect((await list("?q=" + encodeURIComponent("残局"))).items).toHaveLength(1);
  expect((await write("a", { ...up, vote: -1 }, id)).json().score).toBe(1);
  expect((await write("a", { ...up, vote: 0 }, id)).json().score).toBe(2);
  await write("a", { action: "save", saved: true }, id);
  await app.close();
  app = open();
  expect((await list("?scope=saved", "a")).items[0]?.id).toBe(id);
  expect((await list("?scope=saved", "b")).items).toEqual([]);
  expect((await read(id, "b")).vote).toBe(1);
  expect((await read(id)).vote).toBe(0);
  await write("a", { action: "save", saved: false }, id);
  expect((await list("?scope=saved", "a")).items).toEqual([]);
});
