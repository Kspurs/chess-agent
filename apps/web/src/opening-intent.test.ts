import { readFileSync } from "node:fs";
import { ChessRules } from "@chess-agent/chess-domain";
import { expect, it } from "vitest";
import { plans } from "./opening-ideas.js";
import { lineIntents, moveIntent } from "./opening-intent.js";
import { linePositions } from "./opening-library.js";
import type { OpeningLesson } from "./index.js";

function explain(moves: string) {
  return lineIntents(linePositions({ moves, familyId: "", name: "", eco: "" }));
}

it("prepares the whole variation and distinguishes the same SAN in different positions", () => {
  const italian = explain("e4 e5 Nf3 Nc6 Bc4 Bc5");
  expect(italian).toHaveLength(6);
  expect(italian[4]?.purpose).toContain("f7");
  expect(italian[5]?.purpose).toContain("f2");
  expect(explain("e4 e5 Nf3 Nc6 Bb5 a6").at(-1)?.purpose).toContain("b5 象");
  expect(explain("e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6").at(-1)?.purpose).toContain("控制 b5");
  expect(lineIntents([])).toEqual([]);
});

it("grounds other lines in the moves, including captures, castling, check and mate", () => {
  expect(explain("d4 e5 dxe5 Nc6 Nf3 Qe7").at(-1)?.purpose).toContain("e5 兵");
  expect(explain("e4 d5 exd5 Qxd5").at(-1)?.title).toContain("回吃");
  expect(explain("e4 a6 e5 d5 exd6").at(-1)?.title).toBe("吃过路兵");
  expect(explain("e4 e5 Nf3 Nc6 Bc4 Bc5 O-O").at(-1)?.purpose).toContain("f1");
  expect(explain("e4 d5 Bb5+").at(-1)?.title).toContain("将军");
  expect(explain("f3 e5 g4 Qh4#").at(-1)?.title).toBe("将死");
});

it("distinguishes pins, attacks on a defender and pawn support", () => {
  expect(explain("d4 Nf6 c4 e6 Nc3 Bb4").at(-1)?.title).toBe("牵制");
  expect(explain("e4 e5 Nf3 Nc6 Bb5").at(-1)?.title).toBe("攻击马");
  expect(explain("e4 e5 f4 exf4 Nf3 g5").at(-1)?.title).toBe("巩固兵链");
});

it("provides an intent and a coaching prompt for every distinct library prefix", () => {
  const rows = readFileSync(new URL("../../api/openings/lines.tsv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
  const seen = new Map<string, OpeningLesson["positions"][number]>([["", { fen: new ChessRules().state().fen }]]);
  for (const row of rows) {
    let sequence = "";
    for (const move of row.split("\t")[2]!.split(" ")) {
      const before = seen.get(sequence)!;
      sequence = (sequence + " " + move).trimStart();
      if (seen.has(sequence)) continue;
      const { fenAfter: fen, san, uci } = new ChessRules(before.fen).makeMove(move);
      const after = { fen, san, uci };
      const intent = moveIntent(before, after, sequence);
      expect(intent.purpose, sequence).not.toMatch(/undefined|null|NaN/);
      expect(intent.purpose.length, sequence).toBeGreaterThan(10);
      expect(intent.hint, sequence).toContain("？");
      seen.set(sequence, after);
    }
  }
  for (const key of Object.keys(plans)) expect(seen.has(key), key).toBe(true);
  expect(seen.size).toBeGreaterThan(8800);
}, 120000);
