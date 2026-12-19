import { describe, expect, it } from "vitest";
import { ChessRules } from "@chess-agent/chess-domain";
import { openingLines, openings } from "./openings.js";

describe("opening library", () => {
  it("covers every ECO code and pairs each family with an introduction and a playable example", () => {
    const codes = new Set(openingLines.map((row) => row.eco));
    expect(codes.size).toBe(500);
    expect([...codes].every((eco) => /^[A-E]\d{2}$/.test(eco))).toBe(true);
    expect(new Set(openingLines.map((line) => line.moves)).size).toBe(openingLines.length);
    expect(new Set(openings.map((lesson) => lesson.id)).size).toBe(openings.length);
    for (const lesson of openings) {
      expect(lesson.nameZh.length).toBeGreaterThan(1);
      expect(lesson.summaryZh.length).toBeGreaterThan(15);
      const moves = lesson.positions.slice(1).map((p) => p.san).join(" ");
      expect(openingLines.find((row) => row.moves === moves)?.familyId).toBe(lesson.id);
    }
  });

  it("replays every distinct SAN prefix in the catalog", () => {
    const visited = new Map([["", new ChessRules().state().fen]]);
    for (const line of openingLines) {
      let parent = "";
      for (const san of line.moves.split(" ")) {
        const prefix = parent ? parent + " " + san : san;
        if (!visited.has(prefix)) {
          const move = new ChessRules(visited.get(parent)).makeMove(san);
          if (move.san !== san) throw new Error(prefix + " should end in " + move.san);
          visited.set(prefix, move.fenAfter);
        }
        parent = prefix;
      }
    }
    expect(visited.size).toBeGreaterThan(openingLines.length);
  }, 60000);
});
