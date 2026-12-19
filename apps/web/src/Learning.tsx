import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ChessRules } from "@chess-agent/chess-domain";
import { ArrowRight, ArrowUpRight, BookOpen, ChevronLeft, ChevronRight, Flame, Puzzle, RefreshCw, ScanSearch, Send, Sparkles, Swords, Trophy } from "lucide-react";
import { Board, START_FEN } from "./Board.js";
import { requestJson, runAgent, submitPuzzleMove, type NewsStory, type OpeningLesson, type PuzzleSummary, type ReviewSelection } from "./index.js";

export function Coach({ ready, context }: {
  readonly ready: boolean;
  readonly context?: ReviewSelection;
}) {
  const [session, setSession] = useState<string>();
  const [messages, setMessages] = useState<{ role: "user" | "agent"; text: string }[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [messages, busy]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const message = question.trim();
    if (!message || busy || !ready) return;
    setBusy(true);
    setError("");
    setMessages((previous) => [...previous, { role: "user", text: message }]);
    setQuestion("");
    try {
      const response = await runAgent(message, session, context);
      setSession(response.sessionId);
      setMessages((previous) => [...previous, { role: "agent", text: response.result.message }]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not get an answer");
      setQuestion(message);
      setMessages((previous) => previous.slice(0, -1));
    } finally {
      setBusy(false);
    }
  }

  return <section className="chat-panel coach-panel" aria-label={context ? "复盘教练" : "AI 教练"}>
    <h2><Sparkles size={18} />{context ? "向教练提问" : "AI 教练"}</h2>
    {context && <p>{context.variationStep ? `最佳变化 · 第 ${context.variationStep} 步`
      : context.ply === undefined ? "已载入整盘复盘" : `当前局面 · 第 ${context.ply} 个半回合后`}</p>}
    <div className="messages" aria-live="polite">
      {!messages.length && <div className="chat-empty">
        <span className="tile"><Sparkles size={25} /></span>
        <h2>{context ? "想深入了解这盘棋？" : "今天想练什么？"}</h2>
        {(context ? ["这一步为什么不好？", "怎么找到更好的走法？"] :
          ["如何判断什么时候该王车易位？", "怎么识别马的双重攻击？", "帮我安排一周的残局训练"]).map((text) =>
          <button key={text} onClick={() => setQuestion(text)}>{text}<ArrowUpRight size={15} /></button>)}
      </div>}
      {messages.map((message, index) => <div key={index} className={`message ${message.role}`}>{message.text}</div>)}
      {busy && <div className="message agent thinking">教练正在思考…</div>}
      <div ref={end} />
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <form onSubmit={(event) => void submit(event)}>
      <input value={question} disabled={busy} maxLength={4000} onChange={(event) => setQuestion(event.target.value)}
        placeholder={context ? "问问教练这步棋的思路…" : "输入你的国际象棋问题…"} aria-label="向教练提问" />
      <button className="primary" aria-label="发送" disabled={busy || !question.trim() || !ready}><Send size={17} /></button>
    </form>
  </section>;
}

interface PuzzleState extends PuzzleSummary {
  readonly fen: string;
  readonly orientation: "white" | "black";
  readonly lastMove?: string;
  readonly complete?: boolean;
  readonly correct?: boolean;
  readonly feedback?: string;
}

export function PuzzleWorkspace({ ready }: { readonly ready: boolean }) {
  const [puzzle, setPuzzle] = useState<PuzzleState>();
  const [theme, setTheme] = useState("");
  const [hint, setHint] = useState("");
  const [profile, setProfile] = useState<{ rating: number; currentStreak: number }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void requestJson<{ rating: number; currentStreak: number }>("/v1/puzzles/profile", undefined, controller.signal)
      .then(setProfile).catch(() => undefined);
    return () => controller.abort();
  }, [ready]);

  async function task(action: () => Promise<void>) {
    if (busy || !ready) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Puzzle request failed"); }
    finally { setBusy(false); }
  }

  function start(event: FormEvent) {
    event.preventDefault();
    void task(async () => {
      const next = await requestJson<PuzzleSummary>("/v1/puzzles", theme ? { theme } : {});
      setPuzzle({ ...next, fen: next.initialFen, orientation: new ChessRules(next.initialFen).state().turn });
      setHint("");
    });
  }

  async function move(uci: string) {
    if (puzzle === undefined) return;
    const result = await submitPuzzleMove(puzzle.id, uci);
    setPuzzle({
      ...puzzle,
      fen: result.fen,
      correct: result.correct,
      complete: result.complete,
      lastMove: result.opponentMove ?? uci,
      feedback: result.message
    });
    setHint("");
    if (result.complete) {
      const summary = await requestJson<{ rating: number; currentStreak: number }>("/v1/puzzles/profile");
      setProfile(summary);
    }
  }

  return <section className="workspace">
    <div className="board-panel">
      <Board key={puzzle?.id ?? "initial"} fen={puzzle?.fen ?? START_FEN} orientation={puzzle?.orientation ?? "white"}
        lastMove={puzzle?.lastMove} onMove={puzzle && !puzzle.complete && !busy ? (uci) => void task(() => move(uci)) : undefined} />
    </div>
    <div className="feature-panel">
      <h1>战术训练</h1>
      {profile && <div className="training-stats">
        <div><Trophy size={18} />训练等级分<b>{profile.rating}</b></div>
        <div><Flame size={18} />连续答对<b>{profile.currentStreak}</b></div>
      </div>}
      <form className="feature-form" onSubmit={start}>
        <label>训练主题<select value={theme} onChange={(event) => setTheme(event.target.value)}>
          <option value="">全部主题</option>
          <option value="mateIn1">一步杀</option>
          <option value="fork">双重攻击</option>
          <option value="pin">牵制</option>
          <option value="endgame">残局</option>
        </select></label>
        <button className="primary" disabled={!ready || busy} type="submit">{busy ? "请稍候…" : puzzle ? "下一题" : "开始训练"}<ArrowRight size={16} /></button>
      </form>
      {!puzzle && <p>从 Lichess 获取谜题，在棋盘上点击或拖动棋子作答。</p>}
      {puzzle && <section className={`learning-card puzzle-card${puzzle.complete ? (puzzle.correct ? " puzzle-success" : " puzzle-failed") : ""}`}>
        <div><strong>题目难度 {puzzle.rating}</strong><span>{puzzle.complete ? (puzzle.correct ? "回答正确" : "本题结束") : puzzle.orientation === "white" ? "白方先行" : "黑方先行"}</span></div>
        {puzzle.feedback && <p role="status">{puzzle.feedback}</p>}
        {hint && <p role="status">{hint}</p>}
        {!puzzle.complete && <div className="card-actions">
          {[1, 2].map((level) => <button key={level} disabled={busy} onClick={() => void task(async () => {
            const result = await requestJson<{ hint: string }>(`/v1/puzzles/${encodeURIComponent(puzzle.id)}/hints`, { level });
            setHint(result.hint);
          })}>{level === 1 ? "提示思路" : "更多提示"}</button>)}
        </div>}
      </section>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </section>;
}

export function useLibrary<T>(path: string) {
  const [data, setData] = useState<{ items: T[]; unavailableSources?: string[] }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void requestJson<{ items: T[]; unavailableSources?: string[] }>(path, undefined, controller.signal)
      .then(setData)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load content");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path, revision]);
  return { data, loading, error, refresh: () => setRevision((value) => value + 1) };
}

const shortcuts = [
  ["play", Swords, "在线对弈", "挑战棋友或电脑"],
  ["puzzles", Puzzle, "战术训练", "练习 Lichess 谜题"],
  ["review", ScanSearch, "对局复盘", "查看关键失误"],
  ["coach", Sparkles, "AI 教练", "讨论棋局与策略"]
] as const;
const date = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });

export function News() {
  const { data, loading, error, refresh } = useLibrary<NewsStory>("/v1/news");
  const [source, setSource] = useState("");
  const stories = data?.items.filter((story) => !source || story.source === source) ?? [];
  return <section className="home">
    <div className="page-title">
      <h1>棋手工作台</h1>
      <span>{new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" })}</span>
    </div>
    <div className="shortcuts">
      {shortcuts.map(([id, Icon, title, note]) => <a href={"#" + id} key={id} className={"shortcut panel " + id}>
        <span className="tile"><Icon size={20} /></span><ArrowUpRight className="out" size={17} />
        <h2>{title}</h2><span>{note}</span>
      </a>)}
    </div>
    <div className="dashboard">
      <section className="panel feed">
        <div className="panel-title">
          <h2>棋坛资讯</h2>
          <div className="segments">
            {["", "FIDE", "Lichess"].map((s) =>
              <button key={s} aria-pressed={s === source} onClick={() => setSource(s)}>{s || "全部"}</button>)}
          </div>
          <button className="icon-button" disabled={loading} aria-label="刷新资讯" title="刷新资讯" onClick={refresh}><RefreshCw size={16} /></button>
        </div>
        {error && <p className="error" role="alert">资讯暂时不可用，请稍后刷新。{data && "当前为上次获取的资讯。"}</p>}
        {Boolean(data?.unavailableSources?.length) && <p role="status">暂时无法获取：{data?.unavailableSources?.join("、")}</p>}
        {!loading && !error && stories.length === 0 && <p>该来源暂时没有资讯。</p>}
        {loading && !data && <div role="status" className="skeleton" aria-label="加载资讯"><i /><i /><i /><i /></div>}
        <ul className="news-list">{stories.map((story) => <li key={story.url}>
          <a href={story.url} target="_blank" rel="noreferrer">
            <span className="news-byline">
              <b className={story.source === "FIDE" ? "fide" : "lichess"}>{story.source}</b>
              <time dateTime={story.publishedAt}>{date.format(new Date(story.publishedAt))}</time>
            </span>
            <span>{story.title}</span>
            <ArrowUpRight size={16} />
          </a>
        </li>)}</ul>
      </section>
      <OpeningPreview />
    </div>
  </section>;
}

function OpeningPreview() {
  const { data, loading, error, refresh } = useLibrary<OpeningLesson>("/v1/openings?preview=1");
  const [index, setIndex] = useState(5);
  const lesson = data?.items[0];
  const step = Math.min(index, (lesson?.positions.length ?? 1) - 1);
  const position = lesson?.positions[step];
  const board = <Board fen={position?.fen ?? START_FEN} lastMove={position?.uci} />;
  const status = loading ? <p role="status">正在加载开局…</p> :
    error ? <button onClick={refresh}>重新加载开局</button> : null;
  const controls = lesson && <div className="variation-nav">
    <button aria-label="上一步" disabled={step === 0} onClick={() => setIndex(step - 1)}><ChevronLeft size={16} /></button>
    <span>{step ? Math.ceil(step / 2) + (step % 2 ? ". " : "... ") + position?.san : "初始局面"}</span>
    <button aria-label="下一步" disabled={step + 1 >= lesson.positions.length} onClick={() => setIndex(step + 1)}><ChevronRight size={16} /></button>
  </div>;
  return <section className="panel preview">
    <div className="panel-title">
      <h2>开局速览</h2><a href="#openings">全部开局 <ArrowRight size={14} /></a>
    </div>
    {status}
    {lesson && <div className="lesson-name"><BookOpen size={15} />{lesson.nameZh ?? lesson.name}<small>{lesson.eco}</small></div>}
    {board}
    {controls}
    {lesson && <p>{lesson.summaryZh ?? lesson.summary}</p>}
  </section>;
}
