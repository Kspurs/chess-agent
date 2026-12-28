import { BookOpen, Check, ChevronLeft, ChevronRight, Circle, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ChessRules } from "@chess-agent/chess-domain";
import { requestJson, type GameView, type ReviewJob } from "./index.js";
import type { ReviewSummary } from "./review-summary.js";
import { displayEvaluation } from "./evaluation.js";
import { annotateMoves, applyBook, grades, type Annotation, type Grade } from "./move-grades.js";
import "./move-grades.css";

type Moves = GameView["moves"];
type Report = NonNullable<ReviewJob["result"]>;

export function useAnnotations(moves?: Moves, report?: Report) {
  const [lines, setLines] = useState<{ moves: string }[]>();
  const load = !!report && !lines;
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    void requestJson<{ items: { moves: string }[] }>("/v1/openings/lines", undefined, controller.signal)
      .then(data => setLines(data.items)).catch(() => { /* Engine grades still work offline. */ });
    return () => controller.abort();
  }, [load]);
  const engine = useMemo(() => moves && report ? annotateMoves(moves, report.positions ?? []) : undefined, [moves, report]);
  return useMemo(() => engine && moves && lines ? applyBook(engine, moves, lines) : engine, [engine, moves, lines]);
}

export function GradeBadge({ grade }: { grade: Grade }) {
  const [name, english, symbol, color] = grades[grade];
  return <b className="grade-badge" data-grade={grade} style={{ backgroundColor: color }}
    title={name + " · " + english} aria-label={name + " " + english}>
    {grade === "book" ? <BookOpen /> : grade === "best" ? <Star fill="currentColor" />
      : grade === "excellent" ? <Check /> : grade === "good" ? <Circle fill="currentColor" size={8} /> : symbol}
  </b>;
}

export function MoveGrades({ annotations, moves, report, ply, select, summary }: {
  summary: ReviewSummary;
  annotations: readonly Annotation[]; moves: Moves; report: Report; ply: number; select: (ply: number) => void;
}) {
  const current = annotations[ply - 1];
  const before = report.positions?.find(p => p.ply === ply - 1);
  const after = report.positions?.find(p => p.ply === ply);
  const maximum = Math.max(1, ...summary.rows.flatMap(row => [row.white.length, row.black.length]));
  function accuracy(side: "white" | "black") {
    const { accuracy, count } = summary[side];
    return <div className={"accuracy " + side}>
      <span>{side === "white" ? "白方" : "黑方"} · {count} 手</span>
      <strong>{accuracy === null ? "—" : accuracy.toFixed(1) + "%"}</strong>
    </div>;
  }
  function countButton(grade: Grade, side: "white" | "black", plies: number[]) {
    const label = (side === "white" ? "白方" : "黑方") + grades[grade][0];
    return <button disabled={!plies.length} aria-label={label + " " + plies.length + " 手"}
      title={plies.length ? "跳到下一处" + label : label}
      aria-pressed={plies.includes(ply)} onClick={() => select(plies.find(p => p > ply) ?? plies[0]!)}>
      <b>{plies.length}</b>
      <i style={{ width: (plies.length / maximum) * 100 + "%", backgroundColor: grades[grade][3] }} />
    </button>;
  }
  let best;
  if (before?.bestMove) {
    try { best = new ChessRules(before.fen).makeMove(before.bestMove).san; }
    catch { /* Old jobs can contain an invalid engine line. */ }
  }
  return <div className="move-grades">
    <div className="grade-navigation">
      <button aria-label="上一步实战" disabled={!ply} onClick={() => select(ply - 1)}><ChevronLeft size={18} /></button>
      <strong aria-live="polite">{current ? <>
        <GradeBadge grade={current.grade} />
        {Math.ceil(ply / 2)}{ply % 2 ? ". " : "... "}{moves[ply - 1]?.san} · {grades[current.grade][0]}
        <small>{grades[current.grade][1]}</small>
      </> : "起始局面"}</strong>
      <button aria-label="下一步实战" disabled={ply >= moves.length} onClick={() => select(ply + 1)}><ChevronRight size={18} /></button>
    </div>
    {current && <div className="grade-reason">
      <p>{current.reason}</p>
      <small>{before && after && <>白方评分 {displayEvaluation(before).label} → {displayEvaluation(after).label}</>}
        {best && <> · 首选 <b>{best}</b></>}</small>
    </div>}
    <div className="accuracy-pair" aria-label="双方准确率">
      {accuracy("white")}<strong>准确率</strong>{accuracy("black")}
    </div>
    <div className="grade-counts" aria-label="双方着法统计">
      {summary.rows.map(({ grade, white, black }) => <div key={grade}>
        {countButton(grade, "white", white)}
        <span><GradeBadge grade={grade} />{grades[grade][0]}</span>
        {countButton(grade, "black", black)}
      </div>)}
    </div>
    <small>点击两侧数字跳转。准确率按引擎评分变化估算，仅计入有完整评分的着法。</small>
  </div>;
}
