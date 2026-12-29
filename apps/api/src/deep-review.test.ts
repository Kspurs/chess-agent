import { describe, expect, it, vi } from "vitest";
import { ChessRules, parseUciMove, standardPgnMoves, STANDARD_START_FEN } from "@chess-agent/chess-domain";
import type { ReviewArtifact } from "@chess-agent/review";
import type { GameId, JobId, ReviewId, UserId } from "@chess-agent/shared-types";
import { addCommentary, buildReport } from "./deep-report.js";
import { createApi, type AgentRunRequest } from "./index.js";

const user = "alice" as UserId;
const moves = standardPgnMoves("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#");
const game = { color: "black", result: "1-0", moves: moves.map(m => m.san) } as const;
const fenBefore = moves[4]!.fenAfter;
const bestMove = parseUciMove("g7g6");
const review: ReviewArtifact = {
  id: "review" as ReviewId, gameId: "game" as GameId, requestedBy: user,
  gameSummary: game, generatedAt: new Date().toISOString(), analyzedPositions: 8, engineDepth: 18,
  positions: [STANDARD_START_FEN, ...moves.map(m => m.fenAfter)].map((fen, ply) => ({
    fen, ply, perspective: ply % 2 ? "black" : "white", depth: 18,
    score: ply >= 6 ? { type: "mate", value: 7 - ply } : { type: "centipawn", value: 0 },
    bestLine: ply === 6 ? [parseUciMove("h5f7")] : []
  })),
  criticalMoments: [{ ply: 6, fenBefore, playedMove: moves[5]!.uci, bestMove, bestLine: [bestMove],
    themes: ["tactics"], lossCentipawns: 99999, depth: 18, classification: "blunder" }]
};
const note = { ply: 6, best: "g6", text: "漏掉了白后在 f7 的将杀威胁。" };
const commentary = { summary: "黑方漏防。", notes: [note], training: "练习一步杀。" };

describe("deep review", () => {
  it("uses the requested Chess.com player for history and never mixes linked history into PGN", async () => {
    const unused = () => { throw new Error("unused"); };
    const loadGames = vi.fn(async () => []);
    const app = createApi({
      authenticate: { authenticate: async () => user },
      agent: { run: unused }, connectionStatus: async () => ({ lichessConnected: true, username: "other" }),
      strength: { loadGames, analyze: unused },
      workflows: { platform: unused, hasOngoingGames: async () => false,
        puzzles: { createPuzzle: unused, getPuzzle: unused, getHint: unused, trainingProfile: unused },
        reviews: () => ({ startReview: unused, getJob: async (id: JobId) => ({
          id, status: "succeeded", progress: 100, result: { ...review, gameSummary: {
            ...game, ...(id === "pgn" ? { source: "pgn" as const } : { source: "chesscom" as const, username: "bob" })
          } }
        }) }) }
    });
    try {
      for (const id of ["pgn", "chesscom"]) {
        const url = "/v1/reviews/" + id + "/deep";
        expect((await app.inject({ method: "POST", url })).statusCode).toBe(202);
        await vi.waitFor(async () => expect((await app.inject(url)).json().status).toBe("succeeded"));
      }
      expect(loadGames).toHaveBeenCalledExactlyOnceWith("chesscom", "bob", expect.any(AbortSignal));
    } finally { await app.close(); }
  });

  it("rates only the player's choices and uses mover-relative mate scores and legal notation", () => {
    const { report, evidence } = buildReport(review, game);
    expect(report.phases.map(p => p.count)).toEqual([3, 0, 0]);
    expect(report.phases[0]?.accuracy).toBe(68);
    expect(report.phases[1]?.accuracy).toBeNull();
    expect(report.moments[0]).toMatchObject({ move: "3... Nf6", mine: true, after: "被 1 步杀", best: "g6" });
    expect(JSON.parse(evidence).moments[0].reply).toBe("Qxf7#");
    expect(buildReport(review, { ...game, color: "white" }).report.phases[0]).toMatchObject({ count: 4, accuracy: 100 });
    expect(addCommentary(report, JSON.stringify(commentary)).moments[0]?.explanation).toBe(note.text);
    for (const notes of [[], [{ ...note, ply: 3 }], [{ ...note, best: "Nc6" }]]) {
      expect(() => addCommentary(report, JSON.stringify({ ...commentary, notes }))).toThrow();
    }
  });

  it("keeps useful advice but falls back to the engine line for speculative coverage claims", () => {
    const { report } = buildReport(review, game);
    const response = JSON.stringify({
      ...commentary, summary: "白方获胜。Nf3 可以保护 e4 兵。", notes: [{ ...note, text: "f7 无子保护。" }]
    });
    const result = addCommentary(report, response);
    expect(result.summary).toBe("白方获胜。");
    expect(result.moments[0]?.explanation).toContain("Qxf7#");
    expect(result.moments[0]?.explanation).not.toContain("无子保护");
  });

  it("counts late phases and handles a review without critical moments", () => {
    const late = new ChessRules("4k3/8/8/7p/8/8/P7/4K3 b - - 0 25");
    const positions = [review.positions[1]!, review.positions[2]!, review.positions[3]!, review.positions[4]!]
      .map((pos, i) => ({ ...pos, ply: 31 + i, fen: i >= 2 ? late.state().fen : pos.fen }));
    const { report } = buildReport({ ...review, positions, criticalMoments: [] }, game);
    expect(report.phases.map(p => p.count)).toEqual([0, 1, 1]);
    expect(report.moments).toHaveLength(0);
    expect(report.summary).toContain("未标记");
  });

  it("guards ownership and fair play, reuses history and results, and permits retry after bad model output", async () => {
    let time = Date.now();
    const unused = () => { throw new Error("unused"); };
    const hasOngoingGames = vi.fn(async () => false);
    const response = { message: JSON.stringify(commentary), actions: [], messages: [],
      steps: 1, usage: { inputTokens: 1, outputTokens: 1 } };
    const run = vi.fn(async (_request: AgentRunRequest) => response).mockResolvedValueOnce({ ...response, message: "invalid" });
    const loadGames = vi.fn(async () => [1, 2, 3].map(n => ({
      id: String(n), url: "https://lichess.org/" + n, opponent: "Opponent", color: "white" as const, result: "loss" as const,
      playedAt: "2026-01-01T00:00:00Z", moves: moves.slice(0, 1)
    })));
    const app = createApi({
      authenticate: { authenticate: async h => h as UserId | undefined }, now: () => new Date(time),
      connectionStatus: async () => ({ lichessConnected: true, username: "Linked" }),
      strength: { loadGames, analyze: async ({ fen, depth }) => ({
        fen, depth, perspective: "white", variations: ["d2d4", "e2e4"].map((move, i) => ({
          depth, rank: i + 1, moves: [parseUciMove(move)], score: { type: "centipawn", value: -200 * i }
        }))
      }) },
      agent: { run },
      workflows: { platform: unused, hasOngoingGames,
        puzzles: { createPuzzle: unused, getPuzzle: unused, getHint: unused, trainingProfile: unused },
        reviews: () => ({ startReview: unused, getJob: async (id: JobId) => id === "pending"
          ? { id, status: "running", progress: 10 } : { id, status: "succeeded", progress: 100, result: review } }) }
    });
    const url = "/v1/reviews/job/deep";
    const post = (authorization = "alice") => app.inject({ method: "POST", url, headers: { authorization } });
    const get = (authorization = "alice") => app.inject({ url, headers: { authorization } });
    try {
      expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
      expect((await app.inject({ method: "POST", url: "/v1/reviews/pending/deep", headers: { authorization: user } })).statusCode).toBe(409);
      expect((await post("bob")).statusCode).toBe(403);
      hasOngoingGames.mockResolvedValueOnce(true);
      expect((await post()).statusCode).toBe(403);
      expect(run).not.toHaveBeenCalled();
      expect((await post()).statusCode).toBe(202);
      await vi.waitFor(async () => expect((await get()).json().result?.ai).toBe(false));
      expect((await post()).statusCode).toBe(202);
      await vi.waitFor(async () => expect((await get()).json().result?.ai).toBe(true));
      expect((await get()).json().result.history).toContain("3 局在这项出现明显损失");
      const evidence = JSON.parse(run.mock.calls[1]![0].reportEvidence!);
      expect(evidence.trainingFocus.dimension).toBe("开局");
      expect(evidence).not.toHaveProperty("history");
      expect((await post()).statusCode).toBe(200);
      expect((await get("bob")).statusCode).toBe(404);
      hasOngoingGames.mockResolvedValueOnce(true);
      expect((await get()).statusCode).toBe(403);
      expect(loadGames).toHaveBeenCalledOnce();
      expect(run).toHaveBeenCalledTimes(2);
      time += 31 * 60_000;
      expect((await get()).statusCode).toBe(404);
    } finally { await app.close(); }
  });
});
