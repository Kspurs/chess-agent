import type { ReviewPositionEvent } from "@chess-agent/event-protocol";
import type { GameView } from "./index.js";
import { displayEvaluation } from "./evaluation.js";
import { grades, type Annotation, type Grade } from "./move-grades.js";

export function summarizeReview(moves: GameView["moves"], positions: readonly ReviewPositionEvent[], annotations: readonly Annotation[]) {
  const byPly = new Map(positions.map(p => [p.ply, p]));
  const points = Array.from({ length: moves.length + 1 }, (_, ply) => {
    const position = byPly.get(ply);
    return position && displayEvaluation(position);
  });
  const rows = (Object.keys(grades) as Grade[]).map(grade => ({ grade, white: [] as number[], black: [] as number[] }));
  const categories = new Map(rows.map(row => [row.grade, row]));
  const scores = { white: { total: 0, count: 0 }, black: { total: 0, count: 0 } };
  moves.forEach((move, i) => {
    const side = i % 2 ? "black" : "white";
    categories.get(annotations[i]?.grade ?? "unknown")![side].push(i + 1);
    const before = points[i];
    const after = points[i + 1];
    if (!before || !after || byPly.get(i)?.perspective !== side || byPly.get(i + 1)?.perspective === side) return;
    // The evaluation bar's black share is 100 × the black utility used by deep-report.
    // Use its mover-relative drop and the same tolerance as strength-scoring.decisionScore.
    const delta = (after.blackShare - before.blackShare) / 100;
    const loss = byPly.get(i)?.bestMove === move.uci ? 0 : side === "white" ? delta : -delta;
    scores[side].total += 100 * Math.exp(-7 * Math.max(0, loss - 0.015));
    scores[side].count++;
  });
  function result({ total, count }: typeof scores.white) {
    return { accuracy: count ? Math.round(10 * total / count) / 10 : null, count };
  }
  return {
    points, white: result(scores.white), black: result(scores.black),
    rows: rows.filter(row => row.grade !== "unknown" || row.white.length || row.black.length)
  };
}

export type ReviewSummary = ReturnType<typeof summarizeReview>;

// Keep unanalysed plies at their original x positions and break the line at gaps.
export function curveSegments(points: ReviewSummary["points"]) {
  const paths: { x: number; y: number }[][] = [];
  points.forEach((point, i) => {
    if (!point) return;
    if (!points[i - 1]) paths.push([]);
    paths.at(-1)!.push({ x: 100 * i / Math.max(1, points.length - 1), y: 5 + 0.9 * point.blackShare });
  });
  return paths;
}
