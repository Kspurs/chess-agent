import { describe, expect, it, vi } from "vitest";
import { standardPgnMoves } from "@chess-agent/chess-domain";
import type { JobId, UserId } from "@chess-agent/shared-types";
import { createApi } from "./index.js";

const pgn = '[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 {clock} e5 2. Qh5 (2. Nf3) Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';
const action = (path: string) => "/v1/review-imports/" + path;
function fixture() {
  const unused = () => { throw new Error("Unexpected dependency"); };
  const startReview = vi.fn(async () => ({ jobId: "job" as JobId }));
  const active = vi.fn(async () => false);
  const loadGames = vi.fn(async () => [{
    id: "live/1", url: "https://www.chess.com/game/live/1", opponent: "Alice", playedAt: new Date().toISOString(),
    color: "black" as const, result: "loss" as const, moves: standardPgnMoves(pgn)
  }]);
  const app = createApi({
    authenticate: { authenticate: async h => h as UserId | undefined }, agent: { run: unused },
    strength: { loadGames, analyze: unused },
    workflows: { platform: unused, hasOngoingGames: active, reviews: () => ({ startReview, getJob: unused }),
      puzzles: { createPuzzle: unused, getPuzzle: unused, getHint: unused, trainingProfile: unused } }
  });
  const post = (path: string, payload: object) => app.inject({ method: "POST", url: action(path), headers: { authorization: "owner" }, payload });
  return { app, post, active, loadGames, startReview };
}

describe("review imports without a Lichess connection", () => {
  it("loads a public archive and only starts the selected archived game", async () => {
    const { app, post, loadGames, startReview } = fixture();
    try {
      const { items } = (await post("chesscom", { username: "BoB" })).json();
      expect(items[0]).toMatchObject({ orientation: "black", result: "1-0", imported: { username: "bob", white: "Alice" } });
      const body = { source: "chesscom", username: "bob", id: items[0].id };
      expect((await post("start", { ...body, id: "wrong" })).statusCode).toBe(400);
      expect((await post("start", { ...body, color: "white", pgn: "1. f3 e5 0-1" })).statusCode).toBe(202);
      expect(loadGames).toHaveBeenCalledOnce();
      expect(startReview).toHaveBeenCalledWith(body.id, "owner", expect.objectContaining({
        source: "chesscom", username: "bob", color: "black", moves: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"]
      }));
    } finally { await app.close(); }
  });

  it("keeps only mainline moves and uses distinct IDs for opposite perspectives", async () => {
    const { app, post, active, startReview } = fixture();
    try {
      const white = (await post("pgn", { pgn, color: "white" })).json();
      const black = (await post("pgn", { pgn, color: "black" })).json();
      expect(white.id).not.toEqual(black.id);
      expect(black.imported.pgn).toBe("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0");
      const body = { source: "pgn", pgn: black.imported.pgn, color: "black", id: black.id };
      active.mockResolvedValueOnce(true);
      expect((await post("start", body)).statusCode).toBe(403);
      expect((await post("start", { ...body, color: "white" })).statusCode).toBe(400);
      expect(startReview).not.toHaveBeenCalled();
      expect((await post("start", body)).statusCode).toBe(202);
      expect(startReview).toHaveBeenCalledWith(black.id, "owner", expect.objectContaining({ source: "pgn", color: "black", result: "1-0" }));
    } finally { await app.close(); }
  });

  it("rejects missing sessions, unfinished or invalid games and unsupported variants", async () => {
    const { app, post, loadGames } = fixture();
    try {
      expect((await app.inject({ method: "POST", url: action("chesscom"), payload: {} })).statusCode).toBe(401);
      expect((await post("chesscom", { username: "../user" })).statusCode).toBe(400);
      expect(loadGames).not.toHaveBeenCalled();
      for (const input of ["1. e4 e5 *", "1. e5 1-0", '[Variant "Atomic"]\n\n1. e4 1-0',
        "1. e4 1-0\n\n1. d4 0-1", "a".repeat(65537), "1. f3 e5 2. g4 Qh4# 1-0"]) {
        expect((await post("pgn", { pgn: input, color: "white" })).statusCode, input.slice(0, 24)).toBe(400);
      }
    } finally { await app.close(); }
  });
});
