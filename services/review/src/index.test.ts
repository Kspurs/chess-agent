import { describe, expect, it, vi } from "vitest";
import type { Fen, UciMove } from "@chess-agent/chess-domain";
import { InMemoryChessPlatform } from "@chess-agent/platform-adapter";
import { StockfishAnalysisService, UciProcessWorker, type EngineAnalysis, type EngineService } from "@chess-agent/engine";
import type { GameId, Job, JobId, UserId } from "@chess-agent/shared-types";
import { GameReviewService, type ReviewArtifact } from "./index.js";

const userId = "user_1" as UserId;

describe("GameReviewService", () => {
  it("analyzes completed games and selects grounded critical moments", async () => {
    const platform = new InMemoryChessPlatform();
    const created = await platform.createGame({ requesterUserId: userId, mode: "computer", color: "white" }, "game");
    await platform.makeMove(created.game.id, "e4", 0);
    await platform.makeMove(created.game.id, "e5", 1);
    await platform.resign(created.game.id, userId, 2);

    const review = new GameReviewService(platform, immediateEngine([250, 0, -20]), {
      depth: 16,
      pollIntervalMs: 0,
      sleep: async () => undefined,
      now: () => new Date("2026-07-02T00:00:00.000Z")
    });
    const submitted = await review.startReview(created.game.id, userId);
    await vi.waitFor(async () => expect((await review.getJob(submitted.jobId)).status).toBe("succeeded"));
    const job = await review.getJob(submitted.jobId) as Job<ReviewArtifact>;
    expect(job.result).toMatchObject({
      gameId: created.game.id,
      engineDepth: 16,
      analyzedPositions: 3,
      positions: [
        { ply: 0, perspective: "white", score: { type: "centipawn", value: 250 }, bestMove: "e2e4" },
        { ply: 1, perspective: "black", score: { type: "centipawn", value: 0 }, bestMove: "e2e4" },
        { ply: 2, perspective: "white", score: { type: "centipawn", value: -20 }, bestMove: "e2e4" }
      ],
      criticalMoments: [{ ply: 1, classification: "blunder", lossCentipawns: 250 }]
    });
    expect(job.result?.criticalMoments[0]?.bestLine).toEqual(["e2e4"]);
  });

  it.runIf(process.env.RUN_STOCKFISH_INTEGRATION === "true" && Boolean(process.env.STOCKFISH_PATH))(
    "reviews a checkmate with real Stockfish and keeps the winning move out of the mistakes", async () => {
      const platform = new InMemoryChessPlatform();
      const { game } = await platform.createGame({ requesterUserId: userId, mode: "computer", color: "white" }, "mate");
      for (const [index, move] of ["f3", "e5", "g4", "Qh4#"].entries()) await platform.makeMove(game.id, move, index);
      const worker = await UciProcessWorker.create({ binary: process.env.STOCKFISH_PATH!, threads: 1, hashMb: 16 });
      try {
        const service = new GameReviewService(platform, new StockfishAnalysisService([worker]), { depth: 8, pollIntervalMs: 10 });
        const { jobId } = await service.startReview(game.id, userId);
        await vi.waitFor(async () => expect((await service.getJob(jobId, userId)).status).toBe("succeeded"), { timeout: 10000 });
        const { result } = await service.getJob(jobId, userId);
        expect(result?.positions.at(-1)).toMatchObject({ ply: 4, score: { type: "mate", value: 0 } });
        expect(result?.criticalMoments.some(({ ply }) => ply === 4)).toBe(false);
      } finally { await worker.dispose(); }
    }, 20000
  );

  it("resumes imported games from the saved main line without a platform request", async () => {
    const platform = new InMemoryChessPlatform();
    const read = vi.spyOn(platform, "getGame");
    const imported = { source: "chesscom", username: "bob", color: "black", result: "1-0", moves: ["e4", "e5"] } as const;
    const id = "import-job" as JobId;
    const gameId = "chesscom-test" as GameId;
    const saveReviewJob = vi.fn();
    const service = new GameReviewService(platform, immediateEngine([20, -20, 20]), {}, {
      getReview: async () => undefined, saveReview: async () => undefined, saveReviewJob
    });
    service.restoreJob({ owner: userId, job: { id, progress: 35, status: "running" }, gameId, imported });
    await vi.waitFor(async () => expect(await service.getJob(id, userId)).toMatchObject({
      status: "succeeded", result: { gameSummary: imported, analyzedPositions: 3, requestedBy: userId }
    }));
    expect(read).not.toHaveBeenCalled();
    expect(saveReviewJob).toHaveBeenCalledWith(id, userId, expect.objectContaining({ status: "running" }), gameId, imported);
    await expect(service.getJob(id, "someone" as UserId)).rejects.toThrow("User cannot access");
  });

  it("rejects active games", async () => {
    const platform = new InMemoryChessPlatform();
    const created = await platform.createGame({ requesterUserId: userId, mode: "computer", color: "white" }, "active");
    const review = new GameReviewService(platform, immediateEngine([0]), { pollIntervalMs: 0, sleep: async () => undefined });
    const submitted = await review.startReview(created.game.id, userId);
    await vi.waitFor(async () => expect((await review.getJob(submitted.jobId)).status).toBe("failed"));
    expect(await review.getJob(submitted.jobId)).toMatchObject({ error: { message: "Only completed games can be reviewed" } });
  });

  it("resumes once with the original ID, owner and progress even if two polls race", async () => {
    const platform = new InMemoryChessPlatform();
    const { game } = await platform.createGame({ requesterUserId: userId, mode: "computer", color: "white" }, "resume");
    await platform.makeMove(game.id, "e4", 0);
    await platform.resign(game.id, userId, 1);
    const id = "running" as JobId;
    const stored = { owner: userId, gameId: game.id, job: { id, status: "running" as const, progress: 75 } };
    const saveReviewJob = vi.fn();
    const engine = immediateEngine([100, -20]);
    const submitted = vi.spyOn(engine, "submit");
    const review = new GameReviewService(platform, engine, {}, {
      getReview: async () => undefined, saveReview: async () => undefined,
      getReviewJob: async () => stored, saveReviewJob
    });
    await expect(review.getJob(id, "other" as UserId)).rejects.toThrow("User cannot access");
    expect(submitted).not.toHaveBeenCalled();
    await Promise.all([review.getJob(id, userId), review.getJob(id, userId)]);
    review.restoreJob(stored);
    await vi.waitFor(async () => expect(await review.getJob(id, userId)).toMatchObject({
      id, status: "succeeded", result: { gameId: game.id, requestedBy: userId }
    }));
    expect(submitted).toHaveBeenCalledTimes(2);
    expect(saveReviewJob).toHaveBeenCalledWith(id, userId, expect.objectContaining({ progress: 75 }), game.id);
    await expect(review.getJob(id, "other" as UserId)).rejects.toThrow("User cannot access");
  });

  it("marks an interrupted persisted job as retryable only for its owner", async () => {
    const id = "interrupted" as JobId;
    const saveReviewJob = vi.fn();
    const review = new GameReviewService(new InMemoryChessPlatform(), immediateEngine([]), {}, {
      getReview: async () => undefined, saveReview: async () => undefined,
      getReviewJob: async () => ({ owner: userId, job: { id, status: "running", progress: 25 } }),
      saveReviewJob
    });
    await expect(review.getJob(id, "other" as UserId)).rejects.toThrow("User cannot access");
    expect(saveReviewJob).not.toHaveBeenCalled();
    await expect(review.getJob(id, userId)).resolves.toMatchObject({ status: "failed", error: { retryable: true } });
    expect(saveReviewJob).toHaveBeenCalledOnce();
  });
});

function immediateEngine(scores: readonly number[]): EngineService {
  const jobs = new Map<JobId, Job<EngineAnalysis>>();
  let index = 0;
  return {
    submit: async ({ fen, depth }) => {
      const id = `engine_${index}` as JobId;
      const score = scores[index] ?? 0;
      index += 1;
      jobs.set(id, {
        id,
        status: "succeeded",
        progress: 100,
        result: analysis(fen, depth, score)
      });
      return { jobId: id };
    },
    getJob: async (id) => jobs.get(id) as Job<EngineAnalysis>
  };
}

function analysis(fen: Fen, depth: number, score: number): EngineAnalysis {
  return {
    fen,
    perspective: fen.split(" ")[1] === "w" ? "white" : "black",
    depth,
    bestMove: "e2e4" as UciMove,
    variations: [{
      rank: 1,
      depth,
      score: { type: "centipawn", value: score },
      moves: ["e2e4" as UciMove]
    }]
  };
}
