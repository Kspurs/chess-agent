import { expect, it } from "vitest";
import { continuations, indexLines, linePositions, matchesOpening, normalizeSearch } from "./opening-library.js";

const family = { id: "sicilian", name: "Sicilian Defense", nameZh: "西西里防御", eco: "B20", summary: "", positions: [] };
const trunk = "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3";
const lines = indexLines([family], [
  { familyId: family.id, name: "Sicilian Defense: Najdorf Variation", eco: "B90", moves: trunk + " a6" },
  { familyId: family.id, name: "Sicilian Defense: Dragon Variation", eco: "B70", moves: trunk + " g6" }
]);

it("matches names and numbered SAN in order, including the complete ECO code", () => {
  for (const query of ["西西里 纳道尔夫", "Najdorf", "B90", "1. e4 c5 2.Nf3 d6"]) {
    expect(matchesOpening(lines[0]!, normalizeSearch(query))).toBe(true);
  }
  expect(matchesOpening(lines[0]!, normalizeSearch("e4 d6 c5"))).toBe(false);
  expect(matchesOpening(lines[1]!, normalizeSearch("B90"))).toBe(false);
});

it("branches only from the selected prefix and reconstructs the new position", () => {
  const branches = continuations(lines, lines[0]!.moves, 9);
  expect([...branches.keys()].sort()).toEqual(["a6", "g6"]);
  expect(linePositions(branches.get("g6")!).at(-1)?.uci).toBe("g7g6");
  expect(continuations(lines, lines[0]!.moves, 10).size).toBe(0);
});
