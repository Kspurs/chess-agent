import { describe, expect, it } from "vitest";
import { displayEvaluation } from "./evaluation.js";

describe("review evaluation", () => {
  it("keeps the same white advantage in the bar and summary for either side to move", () => {
    const black = displayEvaluation({ perspective: "black", score: { type: "centipawn", value: -23 } });
    const white = displayEvaluation({ perspective: "white", score: { type: "centipawn", value: 23 } });
    expect(black.label).toBe("+0.23");
    expect(black.summary).toBe("黑方行棋 · 白方评分 +0.23");
    expect(black.blackShare).toBeLessThan(50);
    expect(black.blackShare).toBe(white.blackShare);
  });

  it("distinguishes a forced mate from checkmate", () => {
    const mate = displayEvaluation({ perspective: "black", score: { type: "mate", value: 2 } });
    expect(mate).toMatchObject({ label: "M-2", blackShare: 100 });
    const over = displayEvaluation({ perspective: "black", score: { type: "mate", value: 0 } });
    expect(over).toEqual({ label: "#", blackShare: 0, summary: "将死 · 白方胜" });
  });
});
