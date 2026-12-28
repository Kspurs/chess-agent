import { describe, expect, it } from "vitest";
import type { ReviewPositionEvent } from "@chess-agent/event-protocol";
import { curveSegments, summarizeReview } from "./review-summary.js";

const moves = ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6", "h5f7"].map(uci => ({ uci, san: "" }));
const annotations = moves.map((_, i) => ({ grade: i === 5 ? "blunder" as const : "best" as const, reason: "" }));
function position(ply: number, value: number, mate = false): ReviewPositionEvent {
  return { ply, fen: "", bestLine: [], depth: 18, perspective: ply % 2 ? "black" : "white",
    score: { type: mate ? "mate" : "centipawn", value } };
}

describe("review summary", () => {
  it("compares actual plies by color including the last white move and mate zero", () => {
    const positions = [0, 1, 2, 3, 4, 5].map(i => position(i, 0));
    const result = summarizeReview(moves, [...positions, position(6, 1, true), position(7, 0, true)], annotations);
    expect(result.white).toEqual({ accuracy: 100, count: 4 });
    expect(result.black).toEqual({ accuracy: 67.8, count: 3 });
    expect(result.rows.find(r => r.grade === "best")).toMatchObject({ white: [1, 3, 5, 7], black: [2, 4] });
    expect(result.rows.find(r => r.grade === "blunder")).toMatchObject({ white: [], black: [6] });
    expect(result.points.slice(6).map(p => p?.blackShare)).toEqual([0, 0]);
    expect(curveSegments(result.points)[0]?.at(-1)).toEqual({ x: 100, y: 5 });
  });
  it("matches the deep report loss formula for both sides", () => {
    const result = summarizeReview(moves.slice(0, 2), [position(0, 100), position(1, 0), position(2, 100)], annotations);
    const loss = 1 / (1 + Math.exp(-0.5)) - 0.5;
    expect(result.white.accuracy).toBe(Math.round(1000 * Math.exp(-7 * (loss - 0.015))) / 10);
    expect(result.black).toEqual(result.white);
  });
  it("does not penalize the engine's first choice and has no score for a side without moves", () => {
    const result = summarizeReview(moves.slice(0, 1), [{ ...position(0, 25), bestMove: "e2e4" }, position(1, 150)], annotations);
    expect(result.white.accuracy).toBe(100);
    expect(result.black).toEqual({ accuracy: null, count: 0 });
  });
  it("keeps the x axis and the later moves when a score is missing", () => {
    const result = summarizeReview(moves.slice(0, 4), [position(4, 0, true), position(3, 1, true), position(1, 0), position(0, 0)], []);
    expect(result.white.count).toBe(1);
    expect(result.black.count).toBe(1);
    expect(curveSegments(result.points)).toEqual([
      [{ x: 0, y: 50 }, { x: 25, y: 50 }], [{ x: 75, y: 95 }, { x: 100, y: 95 }]
    ]);
    expect(result.rows.find(r => r.grade === "unknown")).toMatchObject({ white: [1, 3], black: [2, 4] });
  });
  it("does not invent a flat line for an old report without positions", () => {
    const result = summarizeReview(moves, [], []);
    expect(curveSegments(result.points)).toEqual([]);
    expect(result.white.accuracy).toBeNull();
    expect(result.black.accuracy).toBeNull();
  });
});
