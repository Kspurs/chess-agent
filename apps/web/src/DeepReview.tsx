import { useEffect, useState } from "react";
import { ChevronRight, Sparkles, Target } from "lucide-react";
import type { DeepReviewJob } from "@chess-agent/shared-types";
import { requestJson, type ReviewJob } from "./index.js";
import "./deep-review.css";

export function DeepReview({ job, busy, start, select, selected, pgn }: {
  pgn?: boolean;
  job: ReviewJob | undefined;
  busy: boolean;
  start: () => Promise<string>;
  select: (ply: number) => void;
  selected: number | undefined;
}) {
  const [intent, setIntent] = useState<{ id: string }>();
  const [deep, setDeep] = useState<DeepReviewJob>();
  const [error, setError] = useState("");
  const engineBusy = job?.status === "queued" || job?.status === "running";
  const id = job?.status === "succeeded" ? job.id : undefined;
  const active = deep?.id === id ? deep : undefined;
  const report = active?.result;
  const waiting = intent !== undefined && intent.id === job?.id && (engineBusy || (!!id && !active));

  async function review() {
    setError("");
    try {
      const target = job && (engineBusy || job.result) ? job.id : await start();
      setIntent({ id: target });
      setDeep(undefined);
      try { sessionStorage.setItem("deep-review-" + target, "start"); } catch { /* optional */ }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法开始复盘");
    }
  }

  useEffect(() => {
    if (!id) return;
    const key = "deep-review-" + id;
    let pending = intent?.id === id;
    try { pending ||= sessionStorage.getItem(key) === "start"; } catch { /* optional */ }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const path = "/v1/reviews/" + encodeURIComponent(id) + "/deep";
    async function poll(create: boolean, restore: boolean) {
      try {
        const next = await requestJson<DeepReviewJob>(path, create ? {} : undefined, controller.signal);
        if (controller.signal.aborted) return;
        setDeep(next);
        setError(next.error?.message ?? "");
        if (create) {
          try { sessionStorage.setItem(key, "read"); } catch { /* optional */ }
        }
        if (next.status === "running" || next.status === "queued") {
          timer = setTimeout(() => void poll(false, false), 1800);
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (!restore) setError(reason instanceof Error ? reason.message : "获取报告失败，请重试。");
        setIntent(undefined);
        setDeep(undefined);
        try { sessionStorage.removeItem(key); } catch { /* optional */ }
      }
    }
    let restore = false;
    try { restore = sessionStorage.getItem(key) === "read"; } catch { /* optional */ }
    if (pending || restore) void poll(pending, !pending);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, intent]);

  const loading = waiting || active?.status === "running" || active?.status === "queued";
  async function engineOnly() {
    setError("");
    try { await start(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "无法开始复盘"); }
  }
  return <section className="deep-review">
    {!report?.ai && <button className="primary" disabled={busy || loading} onClick={() => void review()}>
      <Sparkles size={16} />{loading ? (active?.stage ?? "正在逐步分析棋局…") : report ? "重试 AI 讲解" : "一键 AI 深度复盘"}
    </button>}
    {!report && !loading && !engineBusy && !job?.result && <small>{pgn ? "按所选视角分析本局，讲解关键着法并给出训练建议。" : "逐步分析本局，结合最近最多 50 局给出训练建议。"}</small>}
    {error && <p className="error" role="alert">{error}</p>}
    {report && <>
      <header><Sparkles size={17} /><h2>{report.ai ? "AI 深度复盘" : "引擎报告"}</h2>
        <span>我执{report.side} · {report.result}</span></header>
      {!report.ai && <p role="status">AI 讲解暂不可用，已保留引擎分析。</p>}
      <p>{report.summary}</p>
      <div className="phase-scores" aria-label="我的分阶段准确率">
        {report.phases.map(item => <div key={item.label}>
          <span>{item.label}</span>
          <strong>{item.accuracy === null ? "—" : item.accuracy + "%"}</strong>
          <small>{item.count ? item.count + " 手" : "未进入"}</small>
        </div>)}
      </div>
      <small>我的准确率按走子前后的引擎评估变化估算。</small>
      {!!report.moments.length && <div className="deep-notes">
        <h3>关键着法</h3><small>点击回看落子前的棋盘 · 评分以走子方为准</small>
        {report.moments.map(item => <button key={item.ply} aria-pressed={selected === item.ply} onClick={() => select(item.ply)}>
          <span><b>{item.move}</b> {item.mine ? "我方" : "对手"} · {item.label}<ChevronRight size={16} /></span>
          <small>{item.before} → {item.after} · 首选 {item.best}</small>
          <span>{item.explanation}</span>
          {item.line && <code>推荐变化 · {item.line}</code>}
        </button>)}
      </div>}
      <div className="deep-training"><h3><Target size={16} />下一步训练</h3>
        <p>{report.history}</p><p>{report.training}</p></div>
    </>}
    {!loading && !engineBusy && <button disabled={busy} onClick={() => void engineOnly()}>
      {job?.result ? "重新运行 Stockfish" : "仅运行 Stockfish"}
    </button>}
  </section>;
}
