import type { ReviewPositionEvent } from "@chess-agent/event-protocol";

/** The engine reports scores for the side to move. Keep the display relative to White even after flipping the board. */
export function displayEvaluation({ perspective, score }: Pick<ReviewPositionEvent, "perspective" | "score">) {
  const white = perspective === "white";
  if (score.type === "mate" && score.value === 0) {
    return { label: "#", blackShare: white ? 100 : 0, summary: `将死 · ${white ? "黑" : "白"}方胜` };
  }
  const value = white ? score.value : -score.value;
  const mate = score.type === "mate";
  const label = mate ? `M${value}` : `${value > 0 ? "+" : ""}${(value / 100).toFixed(2)}`;
  const blackShare = mate ? (value > 0 ? 0 : 100) : 50 - 50 * Math.tanh(value / 400);
  const summary = `${white ? "白" : "黑"}方行棋 · 白方评分 ${label}`;
  return { label, blackShare, summary };
}
