import { ChessRules } from "@chess-agent/chess-domain";
import type { ReviewPositionEvent as Position } from "@chess-agent/event-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assessMove, bestLesson, replay, retryMoves, scoreText } from "./retry-moves.js";
import { annotateMoves } from "./move-grades.js";

const rules = new ChessRules();
const moves = "e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7#".split(" ").map(san => rules.makeMove(san));
const before: Position = { ply: 5, fen: moves[4]!.fenAfter, perspective: "black", score: { type: "centipawn", value: 19 },
  bestMove: "g7g6", bestLine: ["g7g6", "h5f3", "g8f6", "h5f3"], depth: 18 };
const actual: Position = { ply: 6, fen: moves[5]!.fenAfter, perspective: "white", score: { type: "mate", value: 1 },
  bestMove: "h5f7", bestLine: ["h5f7"], depth: 18 };
const positions = [before, actual];
const marks = annotateMoves(moves, positions);
const item = retryMoves(moves, positions, marks)[0]!;
const signal = new AbortController().signal;

describe("retrying a review mistake", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the position before the mistake even with sparse position data", () => {
    expect(item).toMatchObject({ ply: 6, played: { san: "Nf6" }, before: { fen: moves[4]!.fenAfter } });
    expect(retryMoves(moves, [{ ...before, bestMove: "f1f8" }, actual], marks)).toEqual([]);
    expect(retryMoves(moves, [before], marks)).toEqual([]);
  });

  it("explains a concrete threat and truncates an invalid variation", () => {
    const { line, text } = bestLesson(item);
    expect(line.map(m => m.san)).toEqual(["g6", "Qf3", "Nf6"]);
    expect(text).toContain("h5 的对方后");
    expect(text).toContain("Qxf7#");
    expect(text).toContain("避开了一步杀");
    expect(replay(before.fen, ["h5f7"])).toEqual([]);
  });

  it("reuses the stored comparison from the black mover's perspective", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await assessMove(item, "g7g6", signal)).toMatchObject({ title: "找到最佳着法", value: 19 });
    expect(await assessMove(item, "g8f6", signal)).toMatchObject({ title: "和实战相同", value: -99999 });
    expect(scoreText(-99999)).toBe("被 1 步杀");
    await expect(assessMove(item, "h5f7", signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("analyzes the new position without sending a game move", async () => {
    const fen = new ChessRules(before.fen).makeMove("Qe7").fenAfter;
    const fetch = vi.fn().mockResolvedValue(Response.json({ fen, perspective: "white", bestMove: "g1f3",
      score: { type: "centipawn", value: 75 } }));
    vi.stubGlobal("fetch", fetch);
    const result = await assessMove(item, "d8e7", signal);
    expect(fetch).toHaveBeenCalledWith("/v1/analysis/position", expect.objectContaining({ body: JSON.stringify({ fen }), signal }));
    expect(result).toMatchObject({ value: -75, title: "比实战更好" });
    expect(result.detail).toContain("Nf3");
  });

  it("recognizes an alternative mate and stalemate for white without an engine request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const fen = "7k/8/5KQ1/8/8/8/8/8 w - - 0 1";
    const test = { ...item, before: { ...before, fen, perspective: "white" as const }, best: "g6g1" };
    expect(await assessMove(test, "g6g7", signal)).toMatchObject({ title: "直接将死", value: 100000 });
    expect(await assessMove(test, "g6f7", signal)).toMatchObject({ value: 0, detail: "这步棋达成和棋。" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not score a response for a different position", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(actual)));
    await expect(assessMove(item, "d8e7", signal)).rejects.toThrow("局面不匹配");
  });
});
