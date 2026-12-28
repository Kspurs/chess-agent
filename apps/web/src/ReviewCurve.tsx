import { useMemo, useState } from "react";
import type { GameView } from "./index.js";
import { curveSegments, type ReviewSummary } from "./review-summary.js";
import "./review-curve.css";

export function ReviewCurve({ points, moves, ply, select, reveal }: {
  points: ReviewSummary["points"]; moves: GameView["moves"]; ply: number; select: (target: number) => void; reveal: () => void;
}) {
  const [hover, setHover] = useState<number>();
  const paths = useMemo(() => curveSegments(points), [points]);
  const last = moves.length;
  if (!paths.length || !last) return null;
  function caption(index: number) {
    const move = index ? Math.ceil(index / 2) + (index % 2 ? ". " : "... ") + moves[index - 1]?.san : "起始局面";
    return move + " · " + (points[index]?.label ?? "缺少评分");
  }
  const focus = hover ?? ply;
  const ticks = Math.min(4, Math.ceil(last / 2));
  return <div className="review-curve">
    <div><strong>局势曲线</strong><output>{caption(focus)}</output></div>
    <div className="curve-track">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {paths.map(segment => {
          const start = segment[0]!.x;
          const end = segment.at(-1)!.x;
          const line = segment.map(p => p.x + "," + p.y).join(" ");
          return <g key={start}>
            <rect x={start} width={end - start} height="100" fill="#363c51" />
            <polygon points={start + ",100 " + line + " " + end + ",100"} fill="#f6f7fc" />
            {start === end ? <circle cx={start} cy={segment[0]!.y} r="1" fill="#8172fa" />
              : <polyline points={line} stroke="#9385ff" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke" />}
          </g>;
        })}
        <path d="M0 50 H100" stroke="#9fa7bf" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      </svg>
      {[ply, ...(focus === ply ? [] : [focus])].map(index => {
        const point = points[index];
        return <div key={index} className={"curve-pin" + (index === ply ? " selected" : "")}
          style={{ left: 100 * index / last + "%" }}>
          {point && <i style={{ top: (5 + point.blackShare * 0.9) + "%" }} />}
        </div>;
      })}
      <input type="range" min={0} max={last} step={1} value={ply} aria-label="局势曲线，选择实战着法"
        aria-valuetext={caption(ply)} onChange={event => select(event.currentTarget.valueAsNumber)}
        onClick={event => {
          // A click on the current ply must also exit an engine variation.
          select(event.currentTarget.valueAsNumber);
          reveal();
        }}
        onPointerMove={event => {
          if (event.pointerType === "touch") return;
          const bounds = event.currentTarget.getBoundingClientRect();
          setHover(Math.round(last * Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))));
        }}
        onPointerLeave={() => setHover(undefined)} onKeyDown={() => setHover(undefined)} />
    </div>
    <div className="curve-axis" aria-hidden="true">
      <span>开局</span>
      {Array.from({ length: ticks }, (_, i) => <span key={i}>{Math.ceil(Math.round(last * (i + 1) / ticks) / 2)}</span>)}
    </div>
    <small>上方白优，下方黑优 · 点击曲线跳转</small>
  </div>;
}
