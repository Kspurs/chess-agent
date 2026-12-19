import { describe, expect, it } from "vitest";
import { practiceFocus, radarShape } from "./strength-chart.js";

describe("strength report", () => {
  it("closes a six-sided chart and scales scores linearly", () => {
    const shape = radarShape([100, 80, 80, 50, 80, 80]);
    expect(shape.outline.match(/M/g)).toHaveLength(6);
    expect(shape.points[0]).toEqual({ x: 0, y: -116 });
    expect(shape.points[3]?.y).toBeCloseTo(58);
    expect(shape.points[2]?.x).toBeCloseTo(-(shape.points[4]?.x ?? 0));
  });

  it("breaks both edges at a missing sample but plots a genuine zero", () => {
    const shape = radarShape([null, 90, 90, 0, 90, 90]);
    expect(shape.points[0]).toBeNull();
    expect(shape.points[3]?.y).toBe(0);
    expect(shape.outline.match(/M/g)).toHaveLength(4);
    expect(radarShape(Array(6).fill(null)).fill).toBe("");
  });

  it("suggests practice for a lower score with evidence, ignoring missing scores", () => {
    const base = { samples: 5, description: "", advice: "" };
    expect(practiceFocus([
      { ...base, key: "endgame", label: "残局", score: null },
      { ...base, key: "tactics", label: "战术", score: 42 },
      { ...base, key: "defense", label: "防守", score: 75 }
    ])?.key).toBe("tactics");
  });
});
