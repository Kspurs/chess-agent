import { describe, expect, it } from "vitest";
import { ChessRules } from "@chess-agent/chess-domain";
import type { ReviewPositionEvent as Position } from "@chess-agent/event-protocol";
import { annotateMoves, applyBook, bookLength } from "./move-grades.js";

function line(san: string, scores: (number | string)[], best: string[] = []) {
  const rules = new ChessRules();
  const start = rules.state().fen;
  const moves = san.split(" ").map(move => rules.makeMove(move));
  const positions: Position[] = scores.map((score, ply) => ({
    ply, fen: ply ? moves[ply - 1]!.fenAfter : start, perspective: ply % 2 ? "black" : "white",
    score: { type: typeof score === "number" ? "centipawn" : "mate", value: Number(score) },
    bestMove: best[ply] ?? "", bestLine: [], depth: 18
  }));
  return { moves, positions, grades: annotateMoves(moves, positions).map(a => a.grade) };
}

describe("move grades", () => {
  it("uses each mover's perspective and keeps grading after the fifth mistake", () => {
    expect(line("e4 e5 Nf3 Nc6 Bb5 a6", [50, 0, 100, 100, 0, 50, 0]).grades)
      .toEqual(["inaccuracy", "mistake", "blunder", "mistake", "inaccuracy", "inaccuracy"]);
  });

  it("distinguishes close alternatives, best moves and a punished mistake", () => {
    expect(line("e4 e5 Nf3 Nc6 Bb5", [10, 10, 39, -20, 150, -151], ["", "", "g1f3", "", "f1b5"]).grades)
      .toEqual(["excellent", "good", "best", "mistake", "great"]);
  });

  it("keeps a best move out of mistakes when adjacent searches disagree", () => {
    expect(line("e4", [70, 60], ["e2e4"]).grades).toEqual(["best"]);
  });

  it("recognizes only matching book prefixes and never hides a blunder", () => {
    const { moves, positions } = line("e4 e5 Nf3", [20, -20, 230, -200]);
    const lines = [{ moves: "e4 c5 Nf3" }, { moves: "e4 e5 Bc4" }];
    expect(bookLength(moves, lines)).toBe(2);
    expect(applyBook(annotateMoves(moves, positions), moves, lines).map(a => a.grade)).toEqual(["book", "blunder", "good"]);
  });

  it("preserves a checkmate even in a named opening trap", () => {
    const san = "f3 e5 g4 Qh4#";
    const { moves, positions } = line(san, [0, 0, 0, "1", "0"]);
    expect(applyBook(annotateMoves(moves, positions), moves, [{ moves: san }]).at(-1)?.grade).toBe("best");
  });

  it("marks the Opera Game queen offer, not the final mate", () => {
    const san = "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#";
    const { moves, positions, grades } = line(san, [...Array(30).fill(0), "2", "-1", "1", "0"],
      [...Array(30).fill(""), "b3b8", "d7b8", "d1d8"]);
    expect(grades.at(-3)).toBe("brilliant");
    expect(grades.at(-1)).toBe("best");
    expect(annotateMoves(moves, positions)[30]?.reason).toContain("Nxb8");
  });

  it("does not reward an even exchange, a defended piece or a losing sacrifice", () => {
    expect(line("e4 e5 Nf3 Nc6 Bb5 a6 Bxc6", [...Array(8).fill(0)], [...Array(6).fill(""), "b5c6"]).grades.at(-1)).toBe("best");
    expect(line("e4 e5 Nf3 Nc6 d4 exd4 Nxd4", [...Array(8).fill(0)], [...Array(6).fill(""), "f3d4"]).grades.at(-1)).toBe("best");
    expect(line("e4 e5 Bc4 Nc6 Bxf7+", [0, 0, 0, 0, 0, 250]).grades.at(-1)).toBe("blunder");
  });

  it("separates missed mate from allowing mate, and preserves ply numbers for missing data", () => {
    const { moves, positions, grades } = line("f3 e5 g4 Nc6", [0, 0, 0, "1", -100]);
    expect(grades.slice(-2)).toEqual(["blunder", "miss"]);
    expect(annotateMoves(moves, positions.filter(p => p.ply !== 1)).map(a => a.grade))
      .toEqual(["unknown", "unknown", "blunder", "miss"]);
  });
});
