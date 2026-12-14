import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { MeetupView, UserId } from "@chess-agent/shared-types";
import { FileStateStore } from "./file-store.js";
import { createApi } from "./index.js";

let dir: string;
let now: Date;
let app: ReturnType<typeof createApi>;
const path = "/v1/meetups";
const draft = {
  title: "周末约棋", startsAt: "2027-01-01T14:00", city: "上海", venue: "市民中心一楼",
  contact: "private-contact", hostName: "白方", capacity: 1, kind: "casual", timeControl: "15+10"
};
function open() {
  return createApi({
    authenticate: { authenticate: async (header) => header?.slice(7) as UserId | undefined },
    agent: { run: async () => { throw new Error("unused"); } },
    meetups: { store: new FileStateStore(join(dir, "state.json")), key: Buffer.alloc(32, 7) },
    now: () => now
  });
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chess-meetups-"));
  now = new Date("2027-01-01T05:00:00Z");
  app = open();
});
afterEach(async () => {
  await app.close();
  await rm(dir, { force: true, recursive: true });
});
const headers = (user?: string) => user ? { authorization: "Bearer " + user } : {};
const post = (user: string, payload: object, id?: string) =>
  app.inject({ method: "POST", url: id ? path + "/" + id : path, headers: headers(user), payload });
const list = async (user?: string) =>
  (await app.inject({ url: path, headers: headers(user) })).json<{ items: MeetupView[] }>().items;

it("keeps contacts encrypted, only grants approved users access, and releases a seat on withdrawal", async () => {
  expect((await post("", draft)).statusCode).toBe(401);
  const created = await post("host", { ...draft, owner: "guest" });
  expect(created.statusCode).toBe(201);
  const { id } = created.json<MeetupView>();
  expect(await readFile(join(dir, "state.json"), "utf8")).not.toContain(draft.contact);
  expect((await post("host", { action: "apply", name: "发起人" }, id)).statusCode).toBe(409);
  const apply = { action: "apply", name: "棋友甲", approved: true };
  expect((await post("guest", apply, id)).json()).toMatchObject({ role: "pending", confirmed: 0 });
  expect((await post("guest", apply, id)).statusCode).toBe(409);
  const [host] = await list("host");
  const approve = { action: "approve", ticket: host!.applicants![0]!.ticket };
  expect((await post("guest", approve, id)).statusCode).toBe(403);
  expect((await post("guest", { action: "cancel" }, id)).statusCode).toBe(403);
  for (const user of [undefined, "guest", "other"]) {
    const [item] = await list(user);
    for (const key of ["contact", "sealedContact", "applicants", "owner"]) expect(item).not.toHaveProperty(key);
  }
  await post("host", approve, id);
  await app.close();
  app = open();
  expect((await list("guest"))[0]).toMatchObject({ role: "approved", status: "full", contact: draft.contact });
  expect((await list("other"))[0]).not.toHaveProperty("contact");
  expect((await post("other", apply, id)).statusCode).toBe(409);
  const left = await post("guest", { action: "withdraw" }, id);
  expect(left.json()).toMatchObject({ status: "open", confirmed: 0, role: "visitor" });
  expect(left.json()).not.toHaveProperty("contact");
});

it("serializes competing approvals and hides cancelled events from the public", async () => {
  const { id } = (await post("host", draft)).json<MeetupView>();
  await Promise.all(["a", "b"].map((name) => post(name, { action: "apply", name }, id)));
  const [before] = await list("host");
  const results = await Promise.all(before!.applicants!.map(({ ticket }) => post("host", { action: "approve", ticket }, id)));
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await list("host"))[0]?.confirmed).toBe(1);
  await post("host", { action: "cancel" }, id);
  expect(await list()).toEqual([]);
  for (const user of ["a", "b", "host"]) {
    const [item] = await list(user);
    expect(item?.status).toBe("cancelled");
    expect(item).not.toHaveProperty("contact");
  }
  expect((await post("a", { action: "withdraw" }, id)).statusCode).toBe(409);
});

it("validates tournament fields, rejects invalid dates and closes registration at the Shanghai start time", async () => {
  const tournament = { ...draft, kind: "tournament", format: "swiss", rounds: 5, capacity: 32 };
  for (const patch of [{ format: "other" }, { capacity: 1 }, { rounds: 1.5 }, { contact: " " },
    { startsAt: "2027-02-30T12:00" }, { startsAt: "2027-01-01T13:00" }]) {
    expect((await post("host", { ...tournament, ...patch })).statusCode).toBe(400);
  }
  const { id } = (await post("host", tournament)).json<MeetupView>();
  expect((await list())[0]).toMatchObject({ kind: "tournament", format: "swiss", rounds: 5, capacity: 32 });
  await post("a", { action: "apply", name: "棋手" }, id);
  const ticket = (await list("host"))[0]?.applicants?.[0]?.ticket;
  expect((await post("host", { action: "decline", ticket }, id)).json().applicants).toEqual([]);
  expect((await list("a"))[0]?.role).toBe("visitor");
  now = new Date("2027-01-01T06:00:00Z");
  expect(await list()).toEqual([]);
  expect((await list("host"))[0]?.status).toBe("started");
  expect((await post("b", { action: "apply", name: "棋手" }, id)).statusCode).toBe(409);
});
