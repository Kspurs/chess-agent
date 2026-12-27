import { describe, expect, it } from "vitest";
import { ChessRules, IllegalMoveError, fenAfterPgnPly, opposite, parseFen, parseUciMove, standardPgnMoves, validatePgn } from "./index.js";

describe("chess value parsing", () => {
  it("accepts valid UCI moves and FEN values", () => {
    expect(parseUciMove("e7e8q")).toBe("e7e8q");
    expect(parseFen("8/8/8/8/8/8/8/8 w - - 0 1")).toContain(" w ");
  });

  it("rejects malformed values", () => {
    expect(() => parseUciMove("e9e4")).toThrow(TypeError);
    expect(() => parseFen("8/8/8 w - - 0 1")).toThrow(TypeError);
  });

  it("returns the opposite color", () => {
    expect(opposite("white")).toBe("black");
    expect(opposite("black")).toBe("white");
  });

  it("distinguishes squares defended by a developed knight from nearby squares", () => {
    const rules = new ChessRules();
    for (const move of ["e4", "e5", "Nf3"]) rules.makeMove(move);
    const attacks = rules.attackedSquares("f3");
    expect(attacks).toContain("e5");
    expect(attacks).toContain("d2");
    expect(attacks).not.toContain("e4");
  });

  it("validates PGN", () => {
    expect(validatePgn("1. e4 e5 2. Nf3 *")).toContain("e4");
    expect(() => validatePgn("not a game")).toThrow(TypeError);
  });

  it("replays compact Lichess SAN move lists to a target ply", () => {
    expect(fenAfterPgnPly("d4 d5 c4 c6 Nc3 Nf6", 3)).toBe("rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2");
  });

  it("extracts the actual game through comments and variations with a position for every ply", () => {
    const moves = standardPgnMoves("1. e4 {[%clk 0:04:59]} 1... e5 (1... d5) 2. Nf3 1-0");
    expect(moves.map(({ uci }) => uci)).toEqual(["e2e4", "e7e5", "g1f3"]);
    expect(moves).toEqual(standardPgnMoves("e4 e5 Nf3"));
    expect(moves[2]).toMatchObject({ ply: 3, san: "Nf3", fenAfter: fenAfterPgnPly("e4 e5 Nf3", 3) });
  });

  it("rejects empty, illegal and nonstandard games in standard history", () => {
    expect(() => standardPgnMoves("1-0")).toThrow();
    expect(() => standardPgnMoves("e4 e3")).toThrow();
    expect(() => standardPgnMoves('[SetUp "1"]\n[FEN "8/P6k/8/8/8/8/7K/8 w - - 0 1"]\n\n1. a8=Q 1-0')).toThrow();
  });
});

describe("authoritative chess rules", () => {
  it("plays legal SAN and UCI moves", () => {
    const chess = new ChessRules();
    expect(chess.makeMove("e2e4").san).toBe("e4");
    expect(chess.makeMove("e5").uci).toBe("e7e5");
    expect(chess.state().turn).toBe("white");
  });

  it("rejects illegal moves with legal alternatives", () => {
    const chess = new ChessRules();
    expect(() => chess.makeMove("e2e5")).toThrow(IllegalMoveError);
    try {
      chess.makeMove("e2e5");
    } catch (error) {
      expect((error as IllegalMoveError).legalMoves.length).toBe(20);
    }
  });

  it("handles castling and promotion", () => {
    const castling = new ChessRules("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
    expect(castling.makeMove("O-O").uci).toBe("e1g1");

    const promotion = new ChessRules("8/P6k/8/8/8/8/7K/8 w - - 0 1");
    expect(promotion.makeMove("a7a8q").san).toContain("=Q");
  });

  it("recognizes checkmate", () => {
    const chess = new ChessRules();
    chess.makeMove("f3");
    chess.makeMove("e5");
    chess.makeMove("g4");
    chess.makeMove("Qh4#");
    expect(chess.state()).toMatchObject({ check: true, checkmate: true, gameOver: true });
  });
});
