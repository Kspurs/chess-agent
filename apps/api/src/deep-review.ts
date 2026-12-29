import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ReviewArtifact } from "@chess-agent/review";
import type { DeepReviewJob, JobId, SessionId, UserId } from "@chess-agent/shared-types";
import { addCommentary, buildReport, reportPrompt } from "./deep-report.js";
import { ApiHttpError, requireString, requireUser } from "./http.js";
import type { ApiOptions } from "./index.js";
import type { registerStrength } from "./strength.js";
import type { ProductWorkflows } from "./workflows.js";

interface Entry {
  owner: UserId;
  job: DeepReviewJob;
  done?: number;
}

export function registerDeepReview(
  app: FastifyInstance, options: ApiOptions, workflows: ProductWorkflows,
  strength: ReturnType<typeof registerStrength> | undefined,
  checkPlay: (user: UserId) => Promise<void>, take: (user: UserId) => Promise<boolean>
) {
  const jobs = new Map<string, Entry>();
  const path = "/v1/reviews/:jobId/deep";
  const now = () => options.now?.().getTime() ?? Date.now();
  const expired = (entry: Entry) => entry.done !== undefined && now() - entry.done >= 30 * 60_000;

  async function history(owner: UserId, game: NonNullable<ReviewArtifact["gameSummary"]>) {
    if (!strength || game.source === "pgn") return;
    if (game.source === "chesscom" && game.username) return strength(owner, "chesscom", game.username);
    const account = await options.connectionStatus?.(owner);
    if (account?.lichessConnected && account.username) return strength(owner, "lichess", account.username);
    const chesscom = await options.chessComLinks?.get(owner);
    if (chesscom) return strength(owner, "chesscom", chesscom.username);
  }

  async function run(entry: Entry, artifact: ReviewArtifact, requestId: string) {
    const { owner } = entry;
    try {
      let gameSummary = artifact.gameSummary;
      if (!gameSummary) {
        const { game } = await workflows.platform(owner).getGame(artifact.gameId);
        if (game.whiteUserId !== owner && game.blackUserId !== owner || game.status === "started" ||
          game.status === "created" || game.variant !== "standard") throw new Error("Invalid game");
        gameSummary = { color: game.blackUserId === owner ? "black" : "white", result: game.result,
          moves: game.moves.map(m => m.san) };
      }
      const profile = await history(owner, gameSummary).catch(() => undefined);
      await checkPlay(owner);
      entry.job = { ...entry.job, stage: "AI 教练正在讲解关键着法", progress: 75 };
      const { report, evidence } = buildReport(artifact, gameSummary, profile);
      let result = report;
      try {
        const response = await options.agent.run({
          userId: owner, requestId, sessionId: randomUUID() as SessionId,
          message: reportPrompt, reportEvidence: evidence
        });
        result = addCommentary(report, response.message);
      } catch {
        options.log?.("[deep-review] commentary unavailable request=" + requestId);
      }
      entry.job = { ...entry.job, stage: "复盘完成", progress: 100, status: "succeeded", result };
    } catch {
      entry.job = { ...entry.job, status: "failed", stage: "复盘中断",
        error: { code: "INTERNAL", message: "未能完成深度复盘，请在对局结束后重试。", retryable: true } };
    } finally {
      entry.done = now();
    }
  }

  type Route = { Params: { jobId: string } };
  app.post<Route>(path, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const owner = await requireUser(request, options.authenticate);
    const id = requireString(request.params.jobId, "jobId", 1, 128) as JobId;
    await checkPlay(owner);
    const review = await workflows.reviews(owner).getJob(id, owner);
    if (review.status !== "succeeded" || !review.result) throw new ApiHttpError(409, "NOT_COMPLETED", "请等待引擎复盘完成。");
    if (review.result.requestedBy !== owner) throw new ApiHttpError(403, "FORBIDDEN", "无法读取这份复盘。");
    if (!await take(owner)) throw new ApiHttpError(429, "RATE_LIMITED", "请求过多，请稍后重试。");
    let active = 0;
    for (const [key, entry] of jobs) {
      if (expired(entry)) { jobs.delete(key); continue; }
      if (entry.owner === owner && key === id && (entry.done === undefined || entry.job.result?.ai)) {
        return reply.code(entry.done === undefined ? 202 : 200).send(entry.job);
      }
      if (entry.done === undefined) {
        if (entry.owner === owner) throw new ApiHttpError(409, "CONFLICT", "已有深度复盘正在生成，请稍候。");
        active++;
      }
    }
    if (active >= 5 || jobs.size >= 500) throw new ApiHttpError(429, "RATE_LIMITED", "复盘任务繁忙，请稍后重试。");
    const entry: Entry = { owner, job: { id, status: "running", stage: review.result.gameSummary?.source === "pgn" ? "正在梳理本局关键着法" : "正在对照最近 50 局棋力表现", progress: 20 } };
    jobs.set(id, entry);
    void run(entry, review.result, request.id);
    return reply.code(202).send(entry.job);
  });

  app.get<Route>(path, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const owner = await requireUser(request, options.authenticate);
    const entry = jobs.get(request.params.jobId);
    if (!entry || entry.owner !== owner || expired(entry)) {
      throw new ApiHttpError(404, "NOT_FOUND", "深度复盘已失效，请重新生成。");
    }
    if (entry.job.result) await checkPlay(owner);
    return entry.job;
  });
}
