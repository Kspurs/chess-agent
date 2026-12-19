import type { StrengthDimension } from "@chess-agent/shared-types";

const radius = 116;

export function radarPoint(axis: number, percent: number) {
  const angle = axis * Math.PI / 3;
  const length = percent * radius / 100;
  return { x: length * Math.sin(angle), y: -length * Math.cos(angle) };
}

export function radarShape(scores: readonly (number | null)[]) {
  const points = scores.map((score, i) => score === null ? null : radarPoint(i, score));
  const edges: string[] = [];
  points.forEach((point, i) => {
    const next = points[(i + 1) % points.length];
    // Leave a gap rather than plotting a missing skill as a score of zero.
    if (point && next) edges.push(`M${point.x},${point.y}L${next.x},${next.y}`);
  });
  return { points, outline: edges.join(" "), fill: edges.map((edge) => edge + "L0,0Z").join(" ") };
}

export function practiceFocus(dimensions: readonly StrengthDimension[]) {
  const scored = dimensions.filter((item) => item.score !== null);
  const sorted = scored.sort((a, b) => Number(a.score) - Number(b.score) || b.samples - a.samples);
  return sorted[0] ?? dimensions.find((item) => item.example) ?? dimensions[0];
}
