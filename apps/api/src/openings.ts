import { readFileSync } from "node:fs";
import { ChessRules } from "@chess-agent/chess-domain";
import { guides } from "./opening-guides.js";
import { variationNote } from "./variation-notes.js";

export function replayOpening(moves: string) {
  const rules = new ChessRules();
  const positions: { fen: string; san?: string; uci?: string }[] = [{ fen: rules.state().fen }];
  for (const move of moves.split(" ")) {
    const { san, uci, fenAfter } = rules.makeMove(move);
    positions.push({ fen: fenAfter, san, uci });
  }
  return positions;
}

const families = new Map(guides.map(([id, name]) => [name, id]));
const rows = readFileSync(new URL("../openings/lines.tsv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);

// Keep the index compact: only the selected line needs to be expanded into FENs.
export const openingLines = rows.map((row) => {
  const [eco, name, moves] = row.split("\t");
  const family = name?.split(/[:,]/)[0];
  const familyId = family && families.get(family);
  if (!eco || !name || !moves || !familyId) throw new Error("Invalid opening: " + row);
  const note = variationNote(family, name);
  return { familyId, eco, name, moves, ...(note ? { note } : {}) };
});

const byMoves = new Map(openingLines.map((line) => [line.moves, line]));
const summaries: Record<string, string> = {
  "italian-game": "Develop quickly and use the bishop on c4 to put pressure on f7.",
  "queens-gambit": "White challenges d5 with the c-pawn. Black holds the center with e6.",
  "sicilian-defense": "Black contests d4 from the flank with c5, creating an asymmetric pawn structure.",
  "caro-kann": "Black prepares d5 with c6. In the Advance Variation, the bishop develops outside the pawn chain."
};

export const openings = guides.map(([id, name, nameZh, summaryZh, featured]) => {
  const line = byMoves.get(featured);
  if (!line || line.familyId !== id) throw new Error("Missing featured line for " + name);
  return {
    id, name, nameZh, summaryZh, eco: line.eco, summary: summaries[id] ?? summaryZh,
    positions: replayOpening(featured)
  };
});
