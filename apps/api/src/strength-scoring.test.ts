import { describe, expect, it, vi } from "vitest";
import { ChessRules, parseFen, parseUciMove, standardPgnMoves } from "@chess-agent/chess-domain";
import type { AnalysisRequest, EngineAnalysis } from "@chess-agent/engine";
import type { StrengthGame } from "./strength-history.js";
import { scoreStrength, type StrengthAnalyzer } from "./strength-scoring.js";

const signal = new AbortController().signal;
const game: StrengthGame = {
  id: "abc12345", url: "https://lichess.org/abc12345", color: "black", opponent: "Bob",
  playedAt: "2026-04-01T00:00:00Z", result: "loss", moves: standardPgnMoves("1. e4 e5")
};
const threeGames = [game, { ...game, result: "draw" as const }, { ...game, result: "win" as const }];

function lines({ fen, depth }: AnalysisRequest, ...scores: [string, number][]): EngineAnalysis {
  return {
    fen, depth, perspective: fen.split(" ")[1] === "w" ? "white" : "black",
    variations: scores.map(([move, value], i) => ({
      depth, rank: i + 1, score: { type: "centipawn", value }, moves: [parseUciMove(move)]
    }))
  };
}

describe("strength scores", () => {
  it("varies the opening samples across games while keeping two decisions per game", async () => {
    const moves = standardPgnMoves("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7");
    const games = Array.from({ length: 5 }, (_, i) => ({ ...game, id: "abc1234" + i, moves }));
    const turns = new Set<number>();
    const analyze: StrengthAnalyzer = async (request) => {
      const turn = Number(request.fen.split(" ")[5]);
      turns.add(turn);
      const move = moves[turn * 2 - 1]!.uci;
      const other = new ChessRules(request.fen).legalMoves().find((item) => item.uci !== move)!;
      return lines(request, [move, 10], [other.uci, 5]);
    };
    const report = await scoreStrength("lichess", "Alice", games, analyze, signal, vi.fn());
    expect(report.positions).toBe(10);
    expect(turns.size).toBeGreaterThan(2);
    expect(report.dimensions[0]?.description).toContain("10 次走出引擎首选");
  });

  it("scores the player's side, flips the opponent evaluation and counts each sampled position once", async () => {
    const analyze = vi.fn<StrengthAnalyzer>(async (request) => request.multiPv === 2
      ? lines(request, ["c7c5", -80], ["e7e6", -240])
      : lines(request, ["g1f3", 300]));
    const progress = vi.fn();
    const report = await scoreStrength("lichess", "Alice", threeGames, analyze, signal, progress);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(analyze.mock.calls[0]![0].fen).toBe(game.moves[0]?.fenAfter);
    expect(analyze.mock.calls[1]![0].fen).toBe(game.moves[1]?.fenAfter);
    expect(progress.mock.calls).toEqual([[1], [2], [3]]);
    expect(report).toMatchObject({ wins: 1, draws: 1, losses: 1, games: 3, positions: 3 });
    expect(report.overall).toBeLessThan(40);
    expect(report.dimensions.map((d) => d.samples)).toEqual([3, 0, 0, 3, 3, 0]);
    expect(report.dimensions[0]?.example).toMatchObject({
      color: "black", moveNumber: 1, played: "e5", best: "c5", bestUci: "c7c5", fenBefore: game.moves[0]!.fenAfter
    });
    expect(report.dimensions[2]?.score).toBeNull();
    const steady = await scoreStrength("lichess", "Alice", threeGames, async (request) =>
      request.multiPv === 2 ? lines(request, ["c7c5", -80], ["e7e6", -82]) : lines(request, ["g1f3", 80]), signal, vi.fn());
    expect(steady.dimensions[0]?.score).toBe(100);
    expect(steady.dimensions[0]?.example).toBeUndefined();
  });

  it("uses the played PV when available and only combines outcomes for games with a lead", async () => {
    const leading = threeGames.map((g) => ({ ...g, color: "white" as const }));
    const analyze = vi.fn<StrengthAnalyzer>(async (request) => lines(request, ["d2d4", 200], ["e2e4", 199]));
    const report = await scoreStrength("chesscom", "Alice", leading, analyze, signal, vi.fn());
    expect(report.dimensions).toHaveLength(6);
    expect(report.dimensions[0]?.score).toBe(100);
    expect(report.dimensions[5]).toMatchObject({ score: 75, samples: 3 });
    expect(report.overall).toBeNull();
    expect(analyze).toHaveBeenCalledOnce();
    const single = await scoreStrength("chesscom", "Alice", [leading[0]!], analyze, signal, vi.fn());
    expect(single.dimensions.every((d) => d.score === null)).toBe(true);
  });

  it("distinguishes late middlegame from low material and skips forced replies", async () => {
    const endgame = parseFen("4k3/8/p7/8/8/6K1/8/8 b - - 0 40");
    const full = parseFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 15");
    const after = (fen: typeof endgame, ply: number, move: string) => ({
      ...game, color: "black" as const,
      moves: [{ ...game.moves[0]!, fenAfter: fen }, { ...new ChessRules(fen).makeMove(move), ply }]
    });
    const games = [after(endgame, 80, "a5"), after(full, 30, "e5")];
    const report = await scoreStrength("lichess", "Alice", games, async (r) => r.fen === endgame
      ? lines(r, ["a6a5", 200], ["e8e7", 10]) : lines(r, ["e7e5", 0], ["d7d5", 0]), signal, vi.fn());
    expect(report.dimensions.map((d) => d.samples)).toEqual([0, 1, 1, 1, 0, 1]);
    const forced = await scoreStrength("lichess", "Alice", [game], async (r) => lines(r, ["e7e5", 0]), signal, vi.fn());
    expect(forced.positions).toBe(0);
    expect(forced.overall).toBeNull();
  });
});
