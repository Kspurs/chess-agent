import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ChessRules } from "@chess-agent/chess-domain";
import type { PlatformEvent, ReviewMomentEvent, ReviewPositionEvent } from "@chess-agent/event-protocol";
import { Board, START_FEN } from "./Board.js";
import { Coach } from "./Learning.js";
import { requestJson, subscribeEvents, type GameView, type ReviewJob } from "./index.js";

function live(status: string): boolean {
  return status === "started" || status === "created";
}

export function GameWorkspace({ connected, ready, reviewing }: {
  readonly connected: boolean;
  readonly ready: boolean;
  readonly reviewing: boolean;
}) {
  const [game, setGame] = useState<GameView>();
  const [recent, setRecent] = useState<readonly GameView[]>();
  const [listError, setListError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [streamLost, setStreamLost] = useState(false);
  const [mode, setMode] = useState<"computer" | "human">("computer");
  const [color, setColor] = useState<"white" | "black">("white");
  const [level, setLevel] = useState(3);
  const [opponent, setOpponent] = useState("");
  const [flipped, setFlipped] = useState(false);
  const [job, setJob] = useState<ReviewJob>();
  const [ply, setPly] = useState<number>();
  const [moment, setMoment] = useState<ReviewMomentEvent>();
  const [variation, setVariation] = useState(0);
  const [clockReceived, setClockReceived] = useState(0);
  const [now, setNow] = useState(Date.now());
  const operation = useRef<{ body: string; id: string }>(undefined);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    void requestJson<{ items: GameView[] }>("/v1/games", undefined, controller.signal)
      .then(({ items }) => setRecent(items))
      .catch((reason: unknown) => { if (!controller.signal.aborted) setListError(String(reason)); });
    return () => controller.abort();
  }, [connected]);

  const sessionId = game?.sessionId;
  useEffect(() => {
    if (sessionId === undefined) return;
    const activeSession = sessionId;
    const controller = new AbortController();
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout>;
    function applyEvent(event: PlatformEvent) {
      sequence = event.sequence;
      if (event.type === "board.position_changed") {
        const { gameId, fen, status, moves } = event.payload;
        setGame((current) => {
          if (current?.sessionId !== activeSession || current.id !== gameId || !live(current.status)) return current;
          const revision = moves?.length ?? current.revision;
          if (revision < current.revision) return current;
          return { ...current, fen, revision, status: status ?? current.status, moves: moves ?? current.moves };
        });
      }
      if (event.type === "game.clock_changed") {
        const { gameId, whiteMs, blackMs, running } = event.payload;
        setClockReceived(Date.now());
        setNow(Date.now());
        setGame((current) => current?.id === gameId && current.sessionId === sessionId
          ? { ...current, clock: { whiteMs, blackMs, running } } : current);
      }
      if (event.type === "game.completed") {
        const { gameId, result } = event.payload;
        setGame((current) => current?.id === gameId && current.sessionId === sessionId
          ? { ...current, status: live(current.status) ? "finished" : current.status, result } : current);
      }
      setStreamLost(false);
    }
    async function listen() {
      try {
        await subscribeEvents(activeSession, applyEvent, controller.signal, sequence);
      } catch {
        // Resume from the last received event after a transport interruption.
      }
      if (!controller.signal.aborted) {
        setStreamLost(true);
        timer = setTimeout(() => void listen(), 1500);
      }
    }
    void listen();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId]);

  useEffect(() => {
    if (game?.status !== "started" || !game.clock?.running) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [game?.status, game?.clock?.running]);

  const jobId = job?.status === "queued" || job?.status === "running" ? job.id : undefined;
  useEffect(() => {
    if (jobId === undefined) return;
    const activeJob = jobId;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await requestJson<ReviewJob>(`/v1/reviews/${encodeURIComponent(activeJob)}`, undefined, controller.signal);
        if (controller.signal.aborted) return;
        setJob(next);
        setError("");
        if (next.status === "queued" || next.status === "running") timer = setTimeout(() => void poll(), 900);
      } catch (reason) {
        if (controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "Could not read review progress");
        timer = setTimeout(() => void poll(), 3500);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId]);

  function openGame(next: GameView) {
    setGame(next);
    setJob(undefined);
    setPly(undefined);
    setMoment(undefined);
    setVariation(0);
    setClockReceived(Date.now());
    setNow(Date.now());
    setFlipped(false);
    setStreamLost(false);
  }

  async function task(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Request failed"); }
    finally { setBusy(false); }
  }

  function start(event: FormEvent) {
    event.preventDefault();
    const options = { mode, color, opponentUsername: opponent.trim(), computerLevel: level };
    const body = JSON.stringify(options);
    if (operation.current?.body !== body) operation.current = { body, id: crypto.randomUUID() };
    const operationId = operation.current.id;
    void task(async () => {
      const next = await requestJson<GameView>("/v1/games", { ...options, operationId });
      operation.current = undefined;
      openGame(next);
    });
  }

  const path = game === undefined ? "" : `/v1/games/${encodeURIComponent(game.id)}`;
  async function changeGame(endpoint: string, data: object) {
    const next = await requestJson<GameView>(`${path}/${endpoint}`, data);
    setGame((current) => {
      if (current?.id !== next.id || next.revision < current.revision || (!live(current.status) && live(next.status))) return current;
      return { ...current, ...next };
    });
  }

  const moments = job?.result?.criticalMoments ?? [];
  const positions = job?.result?.positions ?? [];
  const position = positions.find((entry) => entry.ply === ply);
  const historyPly = reviewing && !live(game?.status ?? "") ? ply : undefined;
  let fen = game?.fen ?? START_FEN;
  let lastMove = game?.moves.at(-1)?.uci;
  if (historyPly !== undefined) {
    const rules = new ChessRules(moment?.fenBefore ?? START_FEN);
    const line = moment === undefined ? game?.moves.slice(0, historyPly).map(({ uci }) => uci) ?? [] : moment.bestLine.slice(0, variation);
    if (position && variation === 0) fen = position.fen;
    else {
      for (const move of line) rules.makeMove(move);
      fen = rules.state().fen;
    }
    lastMove = variation > 0 ? line.at(-1) : game?.moves[historyPly - 1]?.uci;
  }
  const boardColor = game?.orientation ?? color;
  const canMove = !reviewing && !busy && game?.variant === "standard" && game.status === "started" && new ChessRules(fen).state().turn === boardColor;
  const completed = game !== undefined && !live(game.status) && game.moves.length > 0 && game.variant === "standard";
  const clock = game?.clock;
  const board = <Board key={game?.id ?? "initial"} fen={fen} lastMove={lastMove}
    bestMove={reviewing && variation === 0 ? position?.bestMove : undefined}
    orientation={flipped ? (boardColor === "white" ? "black" : "white") : boardColor}
    onMove={canMove ? (move) => void task(() => changeGame("moves", { move, revision: game.revision })) : undefined} />;
  function clockLabel(side: "white" | "black") {
    if (!clock) return "";
    const elapsed = game?.status === "started" && clock.running === side ? Math.max(0, now - clockReceived) : 0;
    const seconds = Math.max(0, Math.ceil(((side === "white" ? clock.whiteMs : clock.blackMs) - elapsed) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  return <section className="workspace">
    <div className="board-panel">
      {clock && !reviewing && <div className="clock-row">
        <span>Black {clockLabel("black")}</span>
        <span>White {clockLabel("white")}</span>
      </div>}
      {reviewing && position && variation === 0 ? <div className="board-stage">
        <Evaluation position={position} />
        {board}
      </div> : board}
      {game && <div className="game-actions">
        <button onClick={() => setFlipped(!flipped)}>Flip board</button>
        {!reviewing && game.status === "created" && <button disabled={busy} onClick={() => void task(() => changeGame("actions", { action: "cancel" }))}>Cancel challenge</button>}
        {!reviewing && game.status === "started" && <>
          {game.mode === "human" && <button disabled={busy} onClick={() => void task(() => changeGame("actions", { action: "offer-draw", revision: game.revision }))}>Offer / accept draw</button>}
          <button className="danger" disabled={busy} onClick={() => {
            if (window.confirm("Resign this game?")) void task(() => changeGame("actions", { action: "resign", revision: game.revision }));
          }}>Resign</button>
        </>}
      </div>}
      {game && <p className="feature-status" role="status">{game.status === "created" ? "Waiting for the opponent to accept the challenge." : `Game ${game.id} · ${game.status}${live(game.status) ? "" : ` · ${game.result}`}`}</p>}
      {streamLost && game && live(game.status) && <p role="status">Reconnecting to game updates…</p>}
      {game && game.moves.length > 0 && <div className="move-history" aria-label="Move history">
        {Array.from({ length: Math.ceil(game.moves.length / 2) }, (_, index) => <div key={index}>
          <span>{index + 1}.</span>
          {game.moves.slice(index * 2, index * 2 + 2).map((move, indexInTurn) => {
            const movePly = index * 2 + indexInTurn + 1;
            return <button key={movePly} className={historyPly === movePly ? "active" : ""} disabled={!reviewing || !completed}
              onClick={() => { setPly(movePly); setMoment(undefined); setVariation(0); }}>{move.san}</button>;
          })}
        </div>)}
      </div>}
    </div>
    <div className="feature-panel">
      <h1>{reviewing ? "Game review" : "Play on Lichess"}</h1>
      {!connected && <p><a href="#accounts">Connect Lichess</a> to play or review your games.</p>}
      {!reviewing && connected && <form className="feature-form" onSubmit={start}>
        <label>Opponent<select value={mode} onChange={(event) => setMode(event.target.value === "human" ? "human" : "computer")}>
          <option value="computer">Lichess computer</option><option value="human">Lichess player</option>
        </select></label>
        <label>Color<select value={color} onChange={(event) => setColor(event.target.value === "black" ? "black" : "white")}>
          <option value="white">White</option><option value="black">Black</option>
        </select></label>
        {mode === "computer"
          ? <label>Computer level<select value={level} onChange={(event) => setLevel(Number(event.target.value))}>
            {Array.from({ length: 8 }, (_, index) => <option key={index}>{index + 1}</option>)}
          </select></label>
          : <label>Lichess username<input value={opponent} maxLength={64} required onChange={(event) => setOpponent(event.target.value)} /></label>}
        <button disabled={!ready || busy || Boolean(game && live(game.status))} type="submit">Start 5+3 game</button>
      </form>}
      {reviewing && game && live(game.status) && <p>Finish the current game or select a completed game below.</p>}
      {reviewing && completed && <div className="card-actions"><button disabled={busy || jobId !== undefined} onClick={() => void task(async () => {
        const { jobId: id } = await requestJson<{ jobId: string }>("/v1/reviews", { gameId: game.id });
        setJob({ id, status: "queued", progress: 0 });
      })}>Run Stockfish review</button></div>}
      {reviewing && job && <section className="analysis-progress">
        <div><strong>Stockfish</strong><span>{job.error?.message ?? `${job.status} · ${job.progress}%`}</span></div>
        <progress value={job.progress} max="100" />
      </section>}
      {reviewing && job?.result && <section className="learning-card review-card">
        <strong>Critical moments</strong>
        {moments.length === 0 && <p>No critical moments were flagged.</p>}
        <div className="moment-list">
          {moments.map((entry) => <button key={entry.ply} onClick={() => { setMoment(entry); setPly(entry.ply - 1); setVariation(0); }}>
            <span>Move {Math.ceil(entry.ply / 2)}{entry.ply % 2 === 0 ? "…" : ""}</span>
            <strong>{entry.classification}</strong>
            <small>{moveLabel(entry.fenBefore, entry.playedMove)} → {moveLabel(entry.fenBefore, entry.bestMove)}</small>
          </button>)}
        </div>
        {position && <p>{position.perspective} to move · {position.score.type === "mate" ? `Mate ${position.score.value}` : `Evaluation ${(position.score.value / 100).toFixed(2)}`}</p>}
        {moment && <div className="card-actions variation-nav">
          <button disabled={variation === 0} onClick={() => setVariation(variation - 1)}>Previous</button>
          <span>{variation === 0 ? "Before the move" : `Best line ${variation}/${moment.bestLine.length}`}</span>
          <button disabled={variation >= moment.bestLine.length} onClick={() => setVariation(variation + 1)}>Next</button>
        </div>}
      </section>}
      {reviewing && job?.status === "succeeded" && <Coach key={job.id} ready={ready}
        context={{ jobId: job.id, ...(position ? { ply: position.ply } : {}) }} />}
      {error && <p className="error" role="alert">{error}</p>}
      {connected && <section className="recent-games">
        <h2>Recent games</h2>
        <div className="card-actions"><button disabled={busy} onClick={() => void task(async () => {
          const { items } = await requestJson<{ items: GameView[] }>("/v1/games");
          setRecent(items);
          setListError("");
        })}>Refresh games</button></div>
        {listError && <p role="alert">{listError}</p>}
        {recent?.length === 0 && <p>No recent games.</p>}
        {recent?.filter((entry) => !reviewing || !live(entry.status)).map((entry) => <button key={entry.id} disabled={busy || entry.id === game?.id}
          onClick={() => void task(async () => openGame(await requestJson<GameView>(`/v1/games/${encodeURIComponent(entry.id)}/session`, {})))}>
          <span>{entry.id}</span><span>{entry.mode === "computer" ? "Computer" : "Human"} · {entry.status} · {entry.result}</span>
        </button>)}
      </section>}
    </div>
  </section>;
}

function moveLabel(fen: string, move: string | undefined): string {
  if (move === undefined) return "—";
  try { return new ChessRules(fen).makeMove(move).san; }
  catch { return move; }
}

function Evaluation({ position }: {
  readonly position: ReviewPositionEvent;
}) {
  const { score, perspective } = position;
  const whiteScore = perspective === "white" ? score.value : -score.value;
  const value = score.type === "mate" ? Math.sign(whiteScore) * 2000 : whiteScore;
  const blackShare = 50 - 50 * Math.tanh(value / 400);
  const label = score.type === "mate" ? `M${whiteScore}` : `${whiteScore > 0 ? "+" : ""}${(whiteScore / 100).toFixed(2)}`;
  return <div className="evaluation-bar" aria-label={`Stockfish evaluation for White ${label}`}>
    <div className="evaluation-black" style={{ height: `${blackShare}%` }} />
    <strong>{label}</strong>
  </div>;
}
