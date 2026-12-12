import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ChessRules } from "@chess-agent/chess-domain";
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

  return <section className="chat-panel coach-panel" aria-label={context ? "Review coach" : "Chess coach"}>
    <h2>{context ? "Ask about this review" : "Chess coach"}</h2>
    {context && <p>{context.variationStep ? `Best line · step ${context.variationStep} from ply ${context.ply}`
      : context.ply === undefined ? "Using the completed game review" : `Using the position after ${context.ply} half-moves`}</p>}
    <div className="messages" aria-live="polite">
      {messages.map((message, index) => <div key={index} className={`message ${message.role}`}>{message.text}</div>)}
      {busy && <div className="message agent thinking">Thinking…</div>}
      <div ref={end} />
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <form onSubmit={(event) => void submit(event)}>
      <input value={question} disabled={busy} maxLength={4000} onChange={(event) => setQuestion(event.target.value)}
        placeholder={context?.variationStep ? "What is the idea behind this line?" : context ? "Why was this move a mistake?" : "Ask a chess question"} aria-label="Chess question" />
      <button disabled={busy || !question.trim() || !ready}>Send</button>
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
      <h1>Puzzles</h1>
      {profile && <p>Training rating {profile.rating} · Streak {profile.currentStreak}</p>}
      <form className="feature-form" onSubmit={start}>
        <label>Theme<select value={theme} onChange={(event) => setTheme(event.target.value)}>
          <option value="">Any theme</option>
          <option value="mateIn1">Mate in one</option>
          <option value="fork">Fork</option>
          <option value="pin">Pin</option>
          <option value="endgame">Endgame</option>
        </select></label>
        <button disabled={!ready || busy} type="submit">{puzzle ? "Next puzzle" : "Start puzzle"}</button>
      </form>
      {puzzle && <section className={`learning-card puzzle-card${puzzle.complete ? (puzzle.correct ? " puzzle-success" : " puzzle-failed") : ""}`}>
        <div><strong>Puzzle rating {puzzle.rating}</strong><span>{puzzle.orientation === "white" ? "White" : "Black"} to play</span></div>
        {puzzle.feedback && <p role="status">{puzzle.feedback}</p>}
        {hint && <p role="status">{hint}</p>}
        {!puzzle.complete && <div className="card-actions">
          {[1, 2].map((level) => <button key={level} disabled={busy} onClick={() => void task(async () => {
            const result = await requestJson<{ hint: string }>(`/v1/puzzles/${encodeURIComponent(puzzle.id)}/hints`, { level });
            setHint(result.hint);
          })}>{level === 1 ? "Small hint" : "Stronger hint"}</button>)}
        </div>}
      </section>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </section>;
}

function useLibrary<T>(path: string) {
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

export function News() {
  const { data, loading, error, refresh } = useLibrary<NewsStory>("/v1/news");
  const [source, setSource] = useState("");
  const stories = data?.items.filter((story) => !source || story.source === source) ?? [];
  return <section className="feature-page">
    <h1>Chess news</h1>
    <div className="feature-form">
      <label>Source<select value={source} onChange={(event) => setSource(event.target.value)}>
        <option value="">All sources</option><option>FIDE</option><option>Lichess</option>
      </select></label>
      <button onClick={refresh} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
    </div>
    {error && <p className="error" role="alert">{error}{data ? " · Showing the last loaded feed." : ""}</p>}
    {Boolean(data?.unavailableSources?.length) && <p role="status">Feed temporarily unavailable: {data?.unavailableSources?.join(", ")}</p>}
    {!loading && !error && stories.length === 0 && <p>No stories from this source.</p>}
    <ul className="news-list">{stories.map((story) => <li key={story.url}>
      <p>{story.source} · <time dateTime={story.publishedAt}>{new Date(story.publishedAt).toLocaleDateString()}</time></p>
      <a href={story.url} target="_blank" rel="noreferrer">{story.title}</a>
    </li>)}</ul>
  </section>;
}

export function Openings() {
  const { data, loading, error, refresh } = useLibrary<OpeningLesson>("/v1/openings");
  const [id, setId] = useState("");
  const [index, setIndex] = useState(0);
  const lesson = data?.items.find((item) => item.id === id) ?? data?.items[0];
  const position = lesson?.positions[index];
  return <section className="workspace">
    <div className="board-panel"><Board fen={position?.fen ?? START_FEN} lastMove={position?.uci} /></div>
    <div className="feature-panel">
      <h1>Learn openings</h1>
      {loading && <p role="status">Loading openings…</p>}
      {error && <><p className="error" role="alert">{error}</p><button onClick={refresh}>Retry</button></>}
      {lesson && <>
        <label>Opening<select value={lesson.id} onChange={(event) => { setId(event.target.value); setIndex(0); }}>
          {data?.items.map((item) => <option key={item.id} value={item.id}>{item.eco} · {item.name}</option>)}
        </select></label>
        <p>{lesson.summary}</p>
        <div className="card-actions variation-nav">
          <button disabled={index === 0} onClick={() => setIndex(index - 1)}>Previous</button>
          <span>{position?.san ?? "Starting position"}</span>
          <button disabled={index >= lesson.positions.length - 1} onClick={() => setIndex(index + 1)}>Next</button>
        </div>
        <div className="opening-moves" aria-label="Opening moves">
          {lesson.positions.slice(1).map((entry, step) => <button className={step + 1 === index ? "selected" : ""} key={step}
            onClick={() => setIndex(step + 1)}>{step % 2 === 0 ? `${step / 2 + 1}. ` : ""}{entry.san}</button>)}
        </div>
      </>}
    </div>
  </section>;
}
