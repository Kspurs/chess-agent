import { createHmac, randomUUID } from "node:crypto";
import { communityTopics, type Topic, type ContributionView, type CommentView, type PostView, type ThreadView, type UserId } from "@chess-agent/shared-types";
import type { FastifyInstance } from "fastify";
import { ApiHttpError, optionalUser, requireRecord, requireUser, type Authenticator } from "./http.js";

interface Contribution {
  id: string;
  author: string;
  createdAt: string;
  text: string;
  votes: Record<string, -1 | 1>;
}
interface Comment extends Contribution {
  parentId: string | null;
  deleted: boolean;
}
export interface Post extends Contribution {
  topic: Topic;
  title: string;
  saves: string[];
  commentCount: number;
  comments: Comment[];
}
export type Summary = Omit<Post, "comments">;
export interface CommunityStore {
  listPosts(): Promise<Summary[]>;
  getPost(id: string): Promise<Post | undefined>;
  insertPost(post: Post): Promise<void>;
  changePost(id: string, update: (post: Post | undefined) => Post | undefined): Promise<Post | undefined>;
}

function invalid(message: string): never { throw new ApiHttpError(400, "BAD_REQUEST", message); }
function missing(): never { throw new ApiHttpError(404, "NOT_FOUND", "帖子或评论不存在"); }
function content(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /\p{Cc}/u.test(value.replace(/[\n\r\t]/g, ""))) {
    invalid(`请输入 1–${max} 字的有效内容`);
  }
  return value.trim();
}
function topic(value: unknown) {
  const found = communityTopics.find((entry) => entry === value);
  if (!found) invalid("请选择已有版块");
  return found;
}
function alias(author: string) { return "棋友 " + author.slice(0, 8); }
function contribution(item: Contribution, viewer: string | undefined): ContributionView {
  return {
    id: item.id, author: alias(item.author), mine: item.author === viewer, createdAt: item.createdAt,
    text: item.text, score: Object.values(item.votes).reduce<number>((n, v) => n + v, 0),
    vote: viewer ? item.votes[viewer] ?? 0 : 0
  };
}
function summary(post: Summary, viewer?: string): PostView {
  return { ...contribution(post, viewer), title: post.title, topic: post.topic,
    commentCount: post.commentCount, saved: !!viewer && post.saves.includes(viewer) };
}
function thread(post: Post, viewer?: string): ThreadView {
  const children = new Map<string | null, Comment[]>();
  for (const comment of post.comments) {
    const group = children.get(comment.parentId) ?? [];
    group.push(comment);
    children.set(comment.parentId, group);
  }
  const comments: CommentView[] = [];
  function visit(parentId: string | null, replyTo: string, depth: number) {
    for (const c of children.get(parentId) ?? []) {
      if (c.deleted && !children.has(c.id)) continue;
      const author = c.deleted ? "已删除" : alias(c.author);
      comments.push({ ...contribution(c, viewer), author, deleted: c.deleted, parentId, replyTo, depth });
      visit(c.id, author, depth + 1);
    }
  }
  visit(null, "", 0);
  return { ...summary(post, viewer), comments };
}

function update(post: Post, author: string, body: Record<string, unknown>, now: Date): Post | undefined {
  const { action, commentId, parentId } = body;
  if (action === "comment") {
    if (post.comments.length >= 200) throw new ApiHttpError(409, "THREAD_FULL", "本帖评论已达上限");
    const parent = parentId == null ? null : post.comments.find((c) => !c.deleted && c.id === parentId) ?? missing();
    const comment = {
      id: randomUUID(), author, createdAt: now.toISOString(), text: content(body.text, 800),
      parentId: parent?.id ?? null, votes: {}, deleted: false
    };
    return { ...post, comments: [...post.comments, comment], commentCount: post.commentCount + 1 };
  }
  if (action === "save") {
    if (typeof body.saved !== "boolean") invalid("请选择收藏或取消收藏");
    const saves = post.saves.filter((id) => id !== author);
    if (body.saved) saves.push(author);
    return { ...post, saves };
  }
  const target = commentId === undefined ? post : post.comments.find((c) => !c.deleted && c.id === commentId) ?? missing();
  if (action === "delete") {
    if (author !== target.author) throw new ApiHttpError(403, "FORBIDDEN", "只能删除自己的内容");
    if (target === post) return undefined;
    return { ...post, commentCount: post.commentCount - 1, comments: post.comments.map((c) => c === target
      ? { ...c, text: "", author: "", votes: {}, deleted: true } : c) };
  }
  if (action !== "vote" || (body.vote !== -1 && body.vote !== 0 && body.vote !== 1)) invalid("无效的操作或投票值");
  const votes = { ...target.votes };
  if (body.vote === 0) delete votes[author];
  else votes[author] = body.vote;
  if (target === post) return { ...post, votes };
  return { ...post, comments: post.comments.map((c) => c === target ? { ...c, votes } : c) };
}

export function registerCommunity(app: FastifyInstance, auth: Authenticator, store: CommunityStore,
  key: Uint8Array, take: (user: UserId) => void, clock: () => Date = () => new Date()) {
  const identity = (id: UserId) => createHmac("sha256", key).update("community/v1:" + id).digest("hex");
  function writer(user: UserId) {
    take(user);
    return identity(user);
  }
  const path = "/v1/community/posts";
  app.get(path, async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const user = await optionalUser(request, auth);
    const viewer = user ? identity(user) : undefined;
    const q = requireRecord(request.query);
    const section = q.topic === undefined ? null : topic(q.topic);
    const search = q.q === undefined ? "" : content(q.q, 80).toLowerCase();
    const sort = q.sort ?? "hot";
    if (sort !== "new" && sort !== "hot") invalid("请选择热门或最新");
    if (q.scope !== undefined && q.scope !== "mine" && q.scope !== "saved") invalid("无效的筛选范围");
    if (q.scope && !user) throw new ApiHttpError(401, "UNAUTHENTICATED", "请先登录");
    const offset = Number(q.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) invalid("无效的分页");
    const now = clock().getTime();
    const rank = (p: PostView) => {
      const hours = Math.max(0, (now - Date.parse(p.createdAt)) / 3600000);
      return (1 + p.score + Math.log2(1 + p.commentCount)) / (2 + hours) ** 1.25;
    };
    const matches = (await store.listPosts())
      .filter((p) => (!section || p.topic === section) && (!search || (p.title + "\n" + p.text).toLowerCase().includes(search)))
      .map((p) => summary(p, viewer))
      .filter((p) => q.scope === "saved" ? p.saved : q.scope === "mine" ? p.mine : true)
      .sort((a, b) => (sort === "hot" ? rank(b) - rank(a) : 0) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const items = matches.slice(offset, offset + 20).map((p) => ({
      ...p, text: p.text.length > 200 ? p.text.slice(0, 200) + "…" : p.text
    }));
    return { items, more: matches.length > offset + items.length, viewer: viewer ? alias(viewer) : null, topics: communityTopics };
  });
  app.get<{ Params: { id: string } }>(path + "/:id", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const user = await optionalUser(request, auth);
    return thread(await store.getPost(request.params.id) ?? missing(), user && identity(user));
  });
  app.post(path, async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const author = writer(await requireUser(request, auth));
    const body = requireRecord(request.body);
    const post: Post = {
      id: randomUUID(), author, createdAt: clock().toISOString(), title: content(body.title, 100).replace(/\s+/g, " "),
      text: content(body.text, 4000), topic: topic(body.topic), votes: {}, saves: [], comments: [], commentCount: 0
    };
    await store.insertPost(post);
    return reply.code(201).send(thread(post, author));
  });
  app.post<{ Params: { id: string } }>(path + "/:id", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const author = writer(await requireUser(request, auth));
    const body = requireRecord(request.body);
    const next = await store.changePost(request.params.id, (post) => update(post ?? missing(), author, body, clock()));
    return next ? thread(next, author) : { deleted: true };
  });
}
