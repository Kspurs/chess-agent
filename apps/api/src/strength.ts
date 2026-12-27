import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ApiError, JobId, StrengthJob, StrengthProvider, UserId } from "@chess-agent/shared-types";
import { ApiHttpError, requireRecord, requireUser, type Authenticator } from "./http.js";
import { loadStrengthGames } from "./strength-history.js";
import { scoreStrength, type StrengthAnalyzer } from "./strength-scoring.js";

export interface StrengthOptions {
  analyze: StrengthAnalyzer;
  loadGames?: typeof loadStrengthGames;
}

interface Entry {
  owner: UserId;
  created: number;
  completed?: number;
  job: StrengthJob;
  done: Promise<void>;
}

const retention = 30 * 60_000;
const reuse = 5 * 60_000;
const path = "/v1/analysis/strength";

function failure(error: unknown): ApiError {
  if (error instanceof ApiHttpError) {
    const code = error.status === 404 ? "NOT_FOUND" : error.status === 429 ? "RATE_LIMITED" : "PROVIDER_UNAVAILABLE";
    return { code, message: error.message, retryable: error.status !== 404 };
  }
  return { code: "INTERNAL", message: "棋力分析未完成，请稍后重试。", retryable: true };
}

export function registerStrength(
  app: FastifyInstance, authenticate: Authenticator, options: StrengthOptions,
  checkPlay: (owner: UserId) => Promise<void>, now: () => Date = () => new Date()
) {
  const entries = new Map<string, Entry>();
  const shutdown = new AbortController();
  // One bounded queue serves both providers and shares Stockfish with individual reviews.
  let tail = Promise.resolve();
  let active = 0;

  async function run(entry: Entry) {
    const { provider, username } = entry.job;
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(180_000)]);
    try {
      signal.throwIfAborted();
      entry.job = { ...entry.job, status: "running" };
      const games = await (options.loadGames ?? loadStrengthGames)(provider, username, signal);
      if (!games.length) throw new ApiHttpError(404, "NOT_FOUND", "没有找到可分析的已结束标准对局，请核对平台和用户名。");
      entry.job = { ...entry.job, total: games.length, progress: 5 };
      const result = await scoreStrength(provider, username, games, options.analyze, signal, (processed) => {
        entry.job = { ...entry.job, processed, progress: 5 + Math.floor(94 * processed / games.length) };
      });
      entry.job = { ...entry.job, status: "succeeded", progress: 100, result };
    } catch (error) {
      entry.job = { ...entry.job, status: "failed", error: failure(error) };
    } finally {
      entry.completed = now().getTime();
      active--;
    }
  }

  app.post(path, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const owner = await requireUser(request, authenticate);
    const { provider, username } = requireRecord(request.body);
    if (provider !== "lichess" && provider !== "chesscom") {
      throw new ApiHttpError(400, "BAD_REQUEST", "请选择 Lichess 或 Chess.com。");
    }
    if (typeof username !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/u.test(username.trim())) {
      throw new ApiHttpError(400, "BAD_REQUEST", "用户名只能包含字母、数字、下划线或短横线。");
    }
    await checkPlay(owner);
    const entry = enqueue(owner, provider, username.trim());
    return reply.code(entry.completed === undefined ? 202 : 200).send(entry.job);
  });

  function enqueue(owner: UserId, provider: StrengthProvider, username: string) {
    const time = now().getTime();
    let recent = 0;
    for (const [id, entry] of entries) {
      const { job, completed } = entry;
      if (completed !== undefined && time - completed >= retention) {
        entries.delete(id);
        continue;
      }
      if (entry.owner !== owner) continue;
      if (entry.created > time - 60_000) recent++;
      if (job.provider === provider && job.username.toLowerCase() === username.trim().toLowerCase() &&
          (completed === undefined || (job.result && time - completed < reuse))) {
        return entry;
      }
      if (completed === undefined) throw new ApiHttpError(409, "CONFLICT", "已有棋力分析正在进行，请稍后重试。");
    }
    if (recent >= 3 || active >= 5 || entries.size >= 500) {
      throw new ApiHttpError(429, "RATE_LIMITED", "分析请求较多，请稍后重试。");
    }
    const job: StrengthJob = {
      id: randomUUID() as JobId, username: username.trim(), provider, status: "queued", processed: 0, total: 0, progress: 0
    };
    const entry: Entry = { job, owner, created: time, done: Promise.resolve() };
    entries.set(job.id, entry);
    active++;
    entry.done = tail = tail.then(() => run(entry));
    return entry;
  }

  app.get<{ Params: { id: string } }>(path + "/:id", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const owner = await requireUser(request, authenticate);
    const entry = entries.get(request.params.id);
    if (!entry || entry.owner !== owner || (entry.completed !== undefined && now().getTime() - entry.completed >= retention)) {
      throw new ApiHttpError(404, "NOT_FOUND", "分析任务不存在或已过期，请重新分析。");
    }
    if (entry.job.result) await checkPlay(owner);
    return entry.job;
  });

  app.addHook("preClose", async () => {
    shutdown.abort();
    await tail;
    entries.clear();
  });

  // Deep reviews join the same limited queue and reuse a recent report for this linked account.
  return async (owner: UserId, provider: StrengthProvider, username: string) => {
    const entry = enqueue(owner, provider, username);
    await entry.done;
    return entry.job.result;
  };
}
