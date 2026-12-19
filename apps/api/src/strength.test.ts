import { describe, expect, it, vi } from "vitest";
import { parseUciMove, standardPgnMoves } from "@chess-agent/chess-domain";
import type { UserId } from "@chess-agent/shared-types";
import { createApi } from "./index.js";
import { ApiHttpError } from "./http.js";
import type { StrengthGame } from "./strength-history.js";
import type { StrengthAnalyzer } from "./strength-scoring.js";

const path = "/v1/analysis/strength";
const game: StrengthGame = {
  id: "abc12345", url: "https://lichess.org/abc12345", color: "white", opponent: "Bob",
  playedAt: "2026-04-01T00:00:00Z", result: "win", moves: standardPgnMoves("1. e4 e5")
};

function fixture() {
  let time = Date.now();
  const loadGames = vi.fn(async (): Promise<StrengthGame[]> => [game]);
  const analyze = vi.fn<StrengthAnalyzer>(async ({ fen, depth }) => ({
    fen, depth, perspective: "white", variations: [parseUciMove("e2e4"), parseUciMove("d2d4")].map((uci, index) => ({
      moves: [uci], rank: index + 1, depth, score: { type: "centipawn", value: 30 }
    }))
  }));
  const hasOngoingGames = vi.fn(async () => false);
  const unused = () => { throw new Error("not used"); };
  const app = createApi({
    authenticate: { authenticate: async (authorization) => authorization as UserId | undefined },
    agent: { run: unused }, strength: { loadGames, analyze },
    workflows: {
      hasOngoingGames, platform: unused, reviews: unused,
      puzzles: { createPuzzle: unused, getPuzzle: unused, getHint: unused, trainingProfile: unused }
    },
    now: () => new Date(time)
  });
  const start = (username = "Alice", provider = "lichess", user = "viewer") => app.inject({
    method: "POST", url: path, headers: { authorization: user }, payload: { provider, username }
  });
  const get = (id: string, user = "viewer") => app.inject({
    url: path + "/" + id, headers: { authorization: user }
  });
  return { app, start, get, loadGames, analyze, hasOngoingGames, advance: (ms: number) => { time += ms; } };
}

describe("strength jobs", () => {
  it("authenticates, validates player input and respects the fair-play gate", async () => {
    const { app, start, loadGames, hasOngoingGames } = fixture();
    try {
      expect((await app.inject({ method: "POST", url: path, payload: {} })).statusCode).toBe(401);
      expect((await start("alice", "other")).statusCode).toBe(400);
      expect((await start("a/b")).statusCode).toBe(400);
      hasOngoingGames.mockResolvedValue(true);
      expect((await start()).statusCode).toBe(403);
      expect(loadGames).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("deduplicates work, isolates reports, and expires cached results", async () => {
    const { app, start, get, loadGames, analyze, advance, hasOngoingGames } = fixture();
    let finish!: (games: StrengthGame[]) => void;
    loadGames.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    try {
      const first = await start(" Alice ");
      expect(first.statusCode).toBe(202);
      const { id } = first.json();
      expect((await start("ALICE")).json().id).toBe(id);
      expect((await start("Bob")).statusCode).toBe(409);
      expect((await get(id)).json()).toMatchObject({ status: "running", total: 0 });
      expect((await get(id, "other")).statusCode).toBe(404);
      finish([game]);
      await vi.waitFor(async () => expect((await get(id)).json()).toMatchObject({
        status: "succeeded", progress: 100, processed: 1, total: 1, result: { games: 1, wins: 1, overall: null }
      }));
      expect((await get(id)).headers["cache-control"]).toBe("no-store");
      expect((await start()).json().id).toBe(id);
      expect(loadGames).toHaveBeenCalledOnce();
      expect(analyze).toHaveBeenCalledOnce();
      hasOngoingGames.mockResolvedValueOnce(true);
      expect((await get(id)).statusCode).toBe(403);
      advance(301_000);
      expect((await start()).json().id).not.toBe(id);
      advance(30 * 60_000);
      expect((await get(id)).statusCode).toBe(404);
    } finally {
      finish([]);
      await app.close();
    }
  });

  it("returns actionable errors for empty histories and upstream failures, and limits retries", async () => {
    const { app, start, get, loadGames, analyze } = fixture();
    try {
      loadGames.mockResolvedValueOnce([]).mockRejectedValueOnce(new ApiHttpError(429, "RATE_LIMITED", "请求过多"));
      analyze.mockRejectedValueOnce(new Error("worker details"));
      for (const code of ["NOT_FOUND", "RATE_LIMITED", "INTERNAL"]) {
        const { id } = (await start("Alice", "chesscom")).json();
        const job = await get(id);
        expect(job.json()).toMatchObject({ status: "failed", error: { code } });
        expect(job.body).not.toContain("worker details");
      }
      expect((await start()).statusCode).toBe(429);
    } finally { await app.close(); }
  });
});
