import { describe, expect, it, vi } from "vitest";
import { ChessRules } from "@chess-agent/chess-domain";
import { InMemoryChessPlatform } from "@chess-agent/platform-adapter";
import { InMemoryPuzzleRepository, PuzzleService } from "@chess-agent/puzzle";
import { ReviewServiceError, type ReviewArtifact } from "@chess-agent/review";
import type { GameId, JobId, PuzzleId, ReviewId, UserId } from "@chess-agent/shared-types";
import { createApi, type AgentRunRequest } from "./index.js";
import { ChessCoach } from "./coach.js";

const user = "alice" as UserId;
const otherUser = "bob" as UserId;
const fen = new ChessRules().state().fen;
const jobId = "job" as JobId;
const artifact: ReviewArtifact = {
  id: "review" as ReviewId,
  gameId: "game" as GameId,
  requestedBy: user,
  generatedAt: "2026-12-11T12:00:00.000Z",
  analyzedPositions: 1,
  engineDepth: 18,
  criticalMoments: [{
    ply: 1, fenBefore: fen, playedMove: new ChessRules().makeMove("e4").uci,
    bestLine: [new ChessRules().makeMove("d4").uci], lossCentipawns: 120, classification: "mistake", themes: [], depth: 18
  }],
  positions: [{ ply: 0, fen, perspective: "white", score: { type: "centipawn", value: 25 }, bestLine: [], depth: 18 }]
};

function fixture() {
  const platform = new InMemoryChessPlatform();
  const repository = new InMemoryPuzzleRepository();
  const rules = new ChessRules();
  repository.import([{
    id: "first" as PuzzleId, initialFen: fen, themes: ["development"], rating: 1200,
    source: "test", license: "CC0", solution: [rules.makeMove("e4").uci]
  }]);
  const puzzles = new PuzzleService(repository);
  const respond = vi.fn(async () => ({ type: "final" as const, message: "Chess answer" }));
  const coach = new ChessCoach({
    agentFramework: "custom", modelName: "test", modelBaseUrl: "http://localhost", ragTopK: 4, agentTimeoutMs: 1000
  }, { respond }, "Answer chess questions.", undefined, {
    load: async () => undefined, save: async () => undefined
  });
  const run = vi.fn((request: AgentRunRequest) => coach.run(request));
  const hasOngoingGames = vi.fn(async () => false);
  const startReview = vi.fn(async () => ({ jobId }));
  const app = createApi({
    authenticate: { authenticate: async (header) => header === "alice" ? user : header === "bob" ? otherUser : undefined },
    agent: { run },
    puzzleMoves: { submitMove: (userId, id, move) => puzzles.submitMove(userId, id as PuzzleId, move) },
    workflows: {
      platform: () => platform, puzzles, hasOngoingGames,
      reviews: () => ({
        startReview,
        getJob: async (id, owner) => {
          if (id !== jobId) throw new ReviewServiceError("NOT_FOUND", "Review job was not found");
          if (owner !== user) throw new ReviewServiceError("FORBIDDEN", "User cannot access this review job");
          return { id, status: "succeeded", progress: 100, result: artifact };
        }
      })
    }
  });
  return { app, run, respond, hasOngoingGames, startReview };
}

describe("product workflows", () => {
  it("plays, controls and starts a finished-game review without invoking a model", async () => {
    const { app, run, startReview } = fixture();
    try {
      const headers = { authorization: "alice" };
      const payload = { mode: "computer", color: "white", operationId: "create-1" };
      const first = await app.inject({ method: "POST", url: "/v1/games", headers, payload });
      expect(first.statusCode).toBe(201);
      const game = first.json();
      const repeated = await app.inject({ method: "POST", url: "/v1/games", headers, payload });
      expect(repeated.json()).toMatchObject({ id: game.id, sessionId: game.sessionId });
      expect((await app.inject({ method: "POST", url: `/v1/games/${game.id}/session`, headers: { authorization: "bob" } })).statusCode).toBe(404);
      expect((await app.inject({ method: "POST", url: "/v1/reviews", headers, payload: { gameId: game.id } })).statusCode).toBe(409);
      const moved = await app.inject({ method: "POST", url: `/v1/games/${game.id}/moves`, headers, payload: { move: "e2e4", revision: 0 } });
      expect(moved.json()).toMatchObject({ revision: 1, moves: [{ san: "e4" }] });
      const stale = await app.inject({ method: "POST", url: `/v1/games/${game.id}/moves`, headers, payload: { move: "e7e5", revision: 0 } });
      expect(stale.statusCode).toBe(409);
      const resigned = await app.inject({ method: "POST", url: `/v1/games/${game.id}/actions`, headers, payload: { action: "resign", revision: 1 } });
      expect(resigned.json()).toMatchObject({ status: "resigned" });
      expect((await app.inject({ method: "POST", url: "/v1/reviews", headers, payload: { gameId: game.id } })).statusCode).toBe(202);
      expect(startReview).toHaveBeenCalledWith(game.id, user);
      expect(run).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("serves legal opening positions and runs puzzles without leaking their answers", async () => {
    const { app, run } = fixture();
    try {
      const catalog = (await app.inject("/v1/openings")).json();
      expect(catalog.items.length).toBeGreaterThan(0);
      expect((await app.inject("/v1/openings?preview=1")).json().items).toEqual([catalog.items[0]]);
      const lines = (await app.inject("/v1/openings/lines?family=sicilian-defense")).json().items;
      const najdorf = lines.find((row: { eco: string }) => row.eco === "B90");
      expect(najdorf.name).toContain("Najdorf");
      expect(najdorf.note).toContain("a6");
      const replay = (await app.inject("/v1/openings/replay?moves=" + encodeURIComponent(najdorf.moves))).json();
      expect(replay.positions.at(-1).san).toBe("a6");
      expect((await app.inject("/v1/openings/replay?moves=bad")).statusCode).toBe(404);
      for (const lesson of catalog.items) {
        const rules = new ChessRules();
        expect(lesson.positions[0].fen).toBe(rules.state().fen);
        for (const step of lesson.positions.slice(1)) expect(rules.makeMove(step.san).fenAfter).toBe(step.fen);
      }
      const headers = { authorization: "alice" };
      const created = await app.inject({ method: "POST", url: "/v1/puzzles", headers, payload: {} });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toEqual({ id: "first", initialFen: fen, rating: 1200, themes: ["development"] });
      const move = await app.inject({ method: "POST", url: "/v1/puzzles/first/moves", headers, payload: { move: "e2e4" } });
      expect(move.json()).toMatchObject({ correct: true, complete: true });
      expect((await app.inject({ url: "/v1/puzzles/profile", headers })).json()).toMatchObject({ attempts: 1 });
      expect(run).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("reconstructs the selected variation from the owned review without attributing the base score to it", async () => {
    const { app, respond, hasOngoingGames } = fixture();
    try {
      const ask = (review: object, authorization = "alice") => app.inject({
        method: "POST", url: "/v1/agent/runs", headers: { authorization }, payload: { message: "Explain", review }
      });
      const selection = { jobId, ply: 0, variationStep: 1 };
      const result = await app.inject({ url: "/v1/reviews/job?variations=true", headers: { authorization: "alice" } });
      const expected = new ChessRules().makeMove("d4").fenAfter;
      expect(result.json().lines[0].positions[0].fen).toBe(expected);
      expect((await ask({ ...selection, fen: "ignored" })).statusCode).toBe(200);
      expect(respond).toHaveBeenCalledWith(expect.objectContaining({
        messages: expect.arrayContaining([expect.objectContaining({
          role: "system", content: expect.stringContaining(JSON.stringify({ fen: expected, basePly: 0, variationStep: 1 }))
        })])
      }));
      expect(JSON.stringify(respond.mock.calls)).not.toContain("centipawn");
      for (const variationStep of [-1, 0, 1.5, 2, "1"]) {
        expect((await ask({ ...selection, variationStep })).statusCode).toBe(400);
      }
      expect((await ask({ jobId, variationStep: 1 })).statusCode).toBe(400);
      expect((await ask(selection, "bob")).statusCode).toBe(403);
      hasOngoingGames.mockResolvedValueOnce(true);
      expect((await ask(selection)).statusCode).toBe(403);
      expect(respond).toHaveBeenCalledOnce();
    } finally { await app.close(); }
  });

  it("grounds coaching in an authorized finished review and blocks coaching during live games", async () => {
    const { app, run, respond, hasOngoingGames } = fixture();
    try {
      const payload = { message: "Why?", review: { jobId, ply: 0 } };
      const answer = await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "alice" }, payload });
      expect(answer.statusCode).toBe(200);
      expect(answer.json().result).toMatchObject({ message: "Chess answer", actions: [] });
      expect(answer.json().result.messages).not.toEqual(expect.arrayContaining([expect.objectContaining({ role: "system" })]));
      expect(respond).toHaveBeenCalledWith(expect.objectContaining({
        tools: [],
        messages: expect.arrayContaining([expect.objectContaining({
          role: "system", content: expect.stringContaining('"value":25')
        })])
      }));
      expect((await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "bob" }, payload })).statusCode).toBe(403);
      hasOngoingGames.mockResolvedValueOnce(true);
      expect((await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "alice" }, payload })).statusCode).toBe(403);
      expect(run).toHaveBeenCalledOnce();
    } finally { await app.close(); }
  });
});
