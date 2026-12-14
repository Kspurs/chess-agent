import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { MeetupView, UserId } from "@chess-agent/shared-types";
import { ApiHttpError, optionalUser, requireRecord, requireUser, type Authenticator } from "./http.js";

type Details = Omit<MeetupView, "confirmed" | "status" | "role" | "contact" | "applicants">;
export interface Meetup {
  details: Details;
  owner: UserId;
  sealedContact: string;
  applicants: { ticket: string; user: UserId; name: string; approved: boolean }[];
  cancelled: boolean;
}

export interface MeetupStore {
  listMeetups(since: string): Promise<Meetup[]>;
  insertMeetup(item: Meetup): Promise<void>;
  changeMeetup(id: string, update: (item: Meetup | undefined) => Meetup): Promise<Meetup>;
}

function invalid(message: string): never { throw new ApiHttpError(400, "BAD_REQUEST", message); }
function conflict(message: string): never { throw new ApiHttpError(409, "CONFLICT", message); }
function field(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || /[\p{Cc}]/u.test(value)) {
    invalid(`请填写${label}（1–${max} 字，单行）`);
  }
  return value.trim();
}
function count(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    invalid(`${label}需为 ${min}–${max} 的整数`);
  }
  return value;
}

const day = 86_400_000;
const shanghai = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 16);

function parseDetails(body: Record<string, unknown>, now: number): Details {
  const { kind, startsAt, format } = body;
  if (kind !== "casual" && kind !== "tournament") invalid("请选择约棋或比赛");
  if (typeof startsAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(startsAt)) invalid("请填写北京时间");
  const start = Date.parse(startsAt + ":00+08:00");
  if (!Number.isFinite(start) || shanghai(start) !== startsAt || start <= now || start > now + 366 * day) {
    invalid("活动须在未来一年内开始（北京时间）");
  }
  const details = {
    id: randomUUID(), kind, startsAt, title: field(body.title, "活动名称", 60),
    hostName: field(body.hostName, "发起人昵称", 24), city: field(body.city, "城市", 32),
    venue: field(body.venue, "公共场地", 120), timeControl: field(body.timeControl, "用时", 32),
    notes: body.notes == null || body.notes === "" ? "" : field(body.notes, "补充说明", 240)
  };
  if (kind === "casual") return { ...details, kind, capacity: count(body.capacity, "招募人数", 1, 64) };
  if (format !== "swiss" && format !== "knockout" && format !== "roundRobin") invalid("请选择赛制");
  return { ...details, kind, format, rounds: count(body.rounds, "轮数", 1, 128), capacity: count(body.capacity, "参赛名额", 2, 128) };
}

// Bind the ciphertext to this invitation. Never put the plaintext in the public fields.
function seal(key: Buffer, id: string, contact: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(id));
  return Buffer.concat([iv, cipher.update(contact, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}
function unseal(key: Buffer, item: Meetup) {
  const data = Buffer.from(item.sealedContact, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(item.details.id));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString("utf8");
}

function roleOf(item: Meetup, user: UserId | undefined) {
  if (user === item.owner) return "host";
  const entry = item.applicants.find((a) => a.user === user);
  return !entry ? "visitor" : entry.approved ? "approved" : "pending";
}
const confirmed = (item: Meetup) => item.applicants.filter((a) => a.approved).length;

function view(item: Meetup, user: UserId | undefined, now: number, key: Buffer): MeetupView {
  const { details, cancelled } = item;
  const role = roleOf(item, user);
  const taken = confirmed(item);
  const status = cancelled ? "cancelled" : details.startsAt <= shanghai(now) ? "started" :
    taken >= details.capacity ? "full" : "open";
  return {
    ...details, confirmed: taken, status, role,
    ...(!cancelled && (role === "host" || role === "approved") ? { contact: unseal(key, item) } : {}),
    ...(role === "host" && !cancelled ? {
      applicants: item.applicants.map(({ ticket, name, approved }) => ({ ticket, name, approved }))
    } : {})
  };
}

function transition(item: Meetup, user: UserId, now: number, body: Record<string, unknown>): Meetup {
  const { action, ticket } = body;
  const { applicants, details } = item;
  const host = user === item.owner;
  if (item.cancelled || details.startsAt <= shanghai(now)) conflict("活动已取消或已开始");
  if (action === "apply") {
    if (roleOf(item, user) !== "visitor") conflict("已参与此活动，请勿重复报名");
    if (confirmed(item) >= details.capacity || applicants.length >= details.capacity + 100) conflict("名额或候选名单已满");
    const name = field(body.name, "报名昵称", 24);
    return { ...item, applicants: [...applicants, { ticket: randomUUID(), user, name, approved: false }] };
  }
  if (action === "withdraw") {
    if (!applicants.some((a) => a.user === user)) conflict("没有可撤回的报名");
    return { ...item, applicants: applicants.filter((a) => a.user !== user) };
  }
  if (!host) throw new ApiHttpError(403, "FORBIDDEN", "只有发起人可以管理活动");
  if (action === "cancel") return { ...item, cancelled: true, sealedContact: "" };
  if (action !== "approve" && action !== "decline") invalid("未知的活动操作");
  const target = applicants.find((a) => a.ticket === ticket);
  if (!target || target.approved) conflict("报名状态已变化，请刷新");
  if (action === "decline") return { ...item, applicants: applicants.filter((a) => a !== target) };
  if (confirmed(item) >= details.capacity) conflict("名额已满");
  return { ...item, applicants: applicants.map((a) => a === target ? { ...a, approved: true } : a) };
}

export function registerMeetups(app: FastifyInstance, auth: Authenticator, store: MeetupStore,
  secret: Uint8Array, take: (user: UserId) => void, clock: () => Date = () => new Date()) {
  const key = Buffer.from(hkdfSync("sha256", secret, "", "chess-agent/meetup-contact/v1", 32));
  app.get("/v1/meetups", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const user = await optionalUser(request, auth);
    const now = clock().getTime();
    const items = await store.listMeetups(shanghai(now - day));
    return { items: items
      .filter((item) => (!item.cancelled && item.details.startsAt > shanghai(now)) || roleOf(item, user) !== "visitor")
      .sort((a, b) => a.details.startsAt.localeCompare(b.details.startsAt))
      .map((item) => view(item, user, now, key)) };
  });

  app.post("/v1/meetups", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const owner = await requireUser(request, auth);
    take(owner);
    const body = requireRecord(request.body);
    const now = clock().getTime();
    const details = parseDetails(body, now);
    const contact = field(body.contact, "联系方式", 100);
    const item = { details, owner, cancelled: false, applicants: [], sealedContact: seal(key, details.id, contact) };
    await store.insertMeetup(item);
    return reply.code(201).send(view(item, owner, now, key));
  });

  app.post<{ Params: { id: string } }>("/v1/meetups/:id", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const user = await requireUser(request, auth);
    take(user);
    const body = requireRecord(request.body);
    const item = await store.changeMeetup(request.params.id, (current) => {
      if (!current) throw new ApiHttpError(404, "NOT_FOUND", "找不到该活动");
      return transition(current, user, clock().getTime(), body);
    });
    return view(item, user, clock().getTime(), key);
  });
}
