import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Radar as RadarIcon, ChevronRight, Lightbulb, ScanSearch, UserRound, X } from "lucide-react";
import type { StrengthDimension, StrengthJob, StrengthProvider, StrengthReport, StrengthSkill } from "@chess-agent/shared-types";
import type { Connections } from "./Accounts.js";
import { Board } from "./Board.js";
import { ApiError, requestJson } from "./index.js";
import { practiceFocus, radarPoint, radarShape } from "./strength-chart.js";
import "./strength.css";

const endpoint = "/v1/analysis/strength";
const storageKey = "metachess.strength.job";
const platforms = { lichess: "Lichess", chesscom: "Chess.com" };
const skills = ["开局", "中局", "残局", "战术", "防守", "优势转化"];

function savedId() {
  try { return sessionStorage.getItem(storageKey) ?? ""; }
  catch { return ""; }
}

function remember(id: string) {
  try {
    if (id) sessionStorage.setItem(storageKey, id);
    else sessionStorage.removeItem(storageKey);
  } catch { /* The live report works with storage disabled. */ }
}

function useAnalysis(active: boolean) {
  const [job, setJob] = useState<StrengthJob>();
  const [pendingId, setPendingId] = useState(savedId);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  function receive(next: StrengthJob) {
    setJob(next);
    const pending = next.status === "queued" || next.status === "running";
    setPendingId(pending ? next.id : "");
    remember(pending || next.result ? next.id : "");
    if (!pending && !next.result) setError(next.error?.message ?? "分析未完成，请重试。");
  }

  useEffect(() => {
    if (!active || !pendingId || error) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await requestJson<StrengthJob>(endpoint + "/" + encodeURIComponent(pendingId), undefined, controller.signal);
        if (controller.signal.aborted) return;
        receive(next);
        if (next.status === "queued" || next.status === "running") timer = setTimeout(() => void poll(), 1200);
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 404) {
          remember("");
          setPendingId("");
          setError("上次分析已失效，请重新分析。");
        } else if (reason instanceof ApiError && reason.status === 403) {
          setError("请在 Lichess 对局结束后继续查看报告。");
        } else setError("暂时无法读取分析进度。");
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, pendingId, error]);

  async function start(provider: StrengthProvider, username: string) {
    if (!active || pendingId || submitting) return;
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(username)) {
      setError("用户名只能包含字母、数字、下划线或短横线。");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      receive(await requestJson<StrengthJob>(endpoint, { provider, username }));
    } catch (reason) {
      setError(reason instanceof ApiError
        ? reason.status === 403 ? "请在 Lichess 对局结束后再分析。" : reason.message
        : "未能提交分析，请检查网络并重试。");
    } finally { setSubmitting(false); }
  }

  return { job, start, busy: submitting || !!pendingId, error, clearError: () => setError(""), canResume: !!pendingId };
}

export function Strength({ active, ready, connections }: {
  active: boolean;
  ready: boolean;
  connections: Connections;
}) {
  const { job, start, busy, error, clearError, canResume } = useAnalysis(active && ready);
  const [choice, setChoice] = useState<StrengthProvider>();
  const [names, setNames] = useState<Partial<Record<StrengthProvider, string>>>({});
  if (!active) return null;
  const linked = { lichess: connections.username, chesscom: connections.chessCom?.username };
  const provider = choice ?? job?.provider ?? (!linked.lichess && linked.chesscom ? "chesscom" : "lichess");
  const username = names[provider] ?? (provider === job?.provider ? job.username : linked[provider] ?? "");
  const report = job?.provider === provider && job.username.toLowerCase() === username.trim().toLowerCase() ? job.result : undefined;
  const pending = job?.status === "queued" || job?.status === "running" ? job : undefined;

  function submit(event: FormEvent) {
    event.preventDefault();
    void start(provider, username.trim());
  }

  return <section className="strength-page">
    <div className="page-title">
      <h1>棋力分析</h1>
      <span>Stockfish · 公开标准对局</span>
    </div>
    <div className={"panel strength-query" + (report ? " compact" : "")}>
      <div>
        {!report && <div className="strength-intro">
          <h2>分析最近 50 局</h2>
          <p>输入平台用户名，从六个维度看实战表现，找到值得复盘的局面和下一步训练方向。</p>
        </div>}
        <form onSubmit={submit}>
          <div className="segments" role="group" aria-label="对局平台">
            {(["lichess", "chesscom"] as const).map((id) =>
              <button type="button" key={id} aria-pressed={provider === id} disabled={busy}
                onClick={() => { setChoice(id); clearError(); }}>{platforms[id]}</button>)}
          </div>
          <label>
            <UserRound size={17} />
            <input aria-label={platforms[provider] + " 用户名"} placeholder={platforms[provider] + " 用户名"}
              value={username} autoCapitalize="none" autoComplete="off" spellCheck={false} required maxLength={64}
              disabled={busy} onChange={(e) => { setNames({ ...names, [provider]: e.target.value }); clearError(); }} />
          </label>
          <button className="primary" disabled={!ready || busy || !username.trim()} type="submit">
            <RadarIcon size={17} />{busy ? "分析中…" : report ? "重新分析" : "开始分析"}
          </button>
        </form>
        {error ? <div role="alert">{error}{canResume && <button onClick={clearError}>继续查询</button>}</div>
          : busy ? <div className="strength-progress" role="status">
            <div>{!pending ? "正在获取分析任务…" : pending.status === "queued" ? "等待分析…" :
              pending.total ? `已分析 ${pending.processed} / ${pending.total} 局` : "正在读取公开棋局…"}
              <b>{pending && pending.progress + "%"}</b>
            </div>
            <progress aria-label="棋力分析进度" max={100} value={pending?.progress} />
          </div> : !report && <small>仅分析已结束的对局，不足 50 局时按实际局数计算。</small>}
      </div>
      {!report && <div className="strength-preview"><Radar /></div>}
    </div>
    {report && <Results key={job?.id} report={report} />}
  </section>;
}

function Radar({ dimensions, selected }: { dimensions?: StrengthDimension[]; selected?: StrengthSkill | undefined }) {
  const labels = dimensions?.map((item) => item.label) ?? skills;
  const { points, outline, fill } = radarShape(dimensions?.map((item) => item.score) ?? []);
  return <svg className="strength-chart" viewBox="-200 -176 400 352" role="img"
    aria-label={dimensions?.map(({ label, score }) => label + (score ?? "样本不足")).join("，") ?? skills.join("、")}>
    {[100, 80, 60, 40, 20].map((r) =>
      <polygon key={r} points={labels.map((_, i) => {
        const { x, y } = radarPoint(i, r);
        return `${x},${y}`;
      }).join(" ")} />)}
    {labels.map((label, i) => {
      const { x, y } = radarPoint(i, 100);
      const score = dimensions?.[i]?.score;
      return <g key={label} className={dimensions && dimensions[i]?.key === selected ? "highlight" : undefined}>
        <line x2={x} y2={y} />
        {!dimensions && <circle cx={x} cy={y} r={4} />}
        <text x={x * 1.22} y={y * 1.28 + (dimensions ? -3 : 5)}
          textAnchor={i % 3 === 0 ? "middle" : x > 0 ? "start" : "end"}>
          {label}
          {dimensions && <tspan x={x * 1.22} dy={19}>{score ?? "—"}</tspan>}
        </text>
      </g>;
    })}
    {dimensions ? <>
      <path fill="currentColor" opacity=".2" d={fill} />
      <path stroke="currentColor" strokeWidth={2.6} fill="none" d={outline} />
      {points.map((point, i) => point && <circle key={i} cx={point.x} cy={point.y}
        r={dimensions[i]?.key === selected ? 6.5 : 4.5} />)}
    </> : <image x={-22} y={-22} width={44} height={44} href="/knight.svg" />}
  </svg>;
}

function date(iso: string) {
  return new Date(iso).toLocaleDateString("zh-CN");
}

function Results({ report }: { report: StrengthReport }) {
  const { dimensions, firstGameAt, lastGameAt, overall } = report;
  const focus = practiceFocus(dimensions);
  const [selection, setSelection] = useState<StrengthSkill>();
  const current = dimensions.find((item) => item.key === selection) ?? focus;
  const example = current?.example;
  const dialog = useRef<HTMLDialogElement>(null);
  return <>
    <div className="strength-results">
      <section className="panel strength-overview">
        <div className="strength-player">
          <div>
            <h2>{report.username}</h2>
            <small>{platforms[report.provider]} · {report.games} 局</small>
          </div>
          <div><small>综合评分</small><strong>{overall ?? "—"} <small>/ 100</small></strong></div>
        </div>
        <Radar dimensions={dimensions} selected={current?.key} />
        <div className="strength-record">
          <span><b>{report.wins}</b> 胜</span><span><b>{report.draws}</b> 和</span><span><b>{report.losses}</b> 负</span>
        </div>
        <small>{date(firstGameAt)} 至 {date(lastGameAt)} · 抽样 {report.positions} 个局面</small>
      </section>
      <section className="panel strength-skills">
        <div className="panel-title"><h2>分项表现</h2><small>选择一项查看建议</small></div>
        {dimensions.map((item) => <button key={item.key} className="strength-row" aria-pressed={item === current}
          onClick={() => setSelection(item.key)}>
          <b>{item.label}</b>
          <span className="strength-track">{item.score !== null && <i style={{ width: item.score + "%" }} />}</span>
          <strong>{item.score ?? "—"}</strong><small>{item.score === null ? "样本不足" : item.samples + " 个局面"}</small>
          <ChevronRight size={15} />
        </button>)}
        {current && <div className="strength-tip" aria-live="polite">
          <h3><Lightbulb size={17} />{current === focus && current.score !== null ? "优先练习 · " : ""}{current.label}</h3>
          <p>{current.description}</p>
          <p>{current.advice}</p>
          {example && <div>
            <span>第 {example.moveNumber} 回合，实战 <b>{example.played}</b>，推荐 <b>{example.best}</b></span>
            <button onClick={() => dialog.current?.showModal()}><ScanSearch size={15} />查看局面</button>
          </div>}
        </div>}
      </section>
    </div>
    <p className="strength-notes">Stockfish 深度 {report.depth}，根据抽样着法的局面评价损失打分，优势转化还计入胜和负。每项满分 100。
      优势转化至少需要 3 局曾占优的对局，其他分项至少需要 3 个局面。至少三项有分数时取平均作为综合评分。评分仅反映近期表现，与平台等级分不同。
      报告生成于 {new Date(report.generatedAt).toLocaleString("zh-CN")}，5 分钟内重复分析会沿用此报告。</p>
    {example && <dialog className="strength-example" ref={dialog} aria-label="实战局面">
      <div>
        <div className="panel-title">
          <h2>执{example.color === "white" ? "白" : "黑"}对阵 {example.opponent}</h2>
          <button className="icon-button" aria-label="关闭实战局面" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </div>
        <Board fen={example.fenBefore} orientation={example.color} bestMove={example.bestUci} />
        <p>第 {example.moveNumber} 回合，实战 <b>{example.played}</b>。箭头指向推荐走法 <b>{example.best}</b>。</p>
        <a href={example.url} target="_blank" rel="noreferrer">查看原局 <ArrowUpRight size={15} /></a>
      </div>
    </dialog>}
  </>;
}
