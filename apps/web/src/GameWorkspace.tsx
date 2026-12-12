import { PlayLobby } from "./PlayLobby.js";
import { useEffect, useState } from "react";
import { ChessRules } from "@chess-agent/chess-domain";
import type { PlatformEvent, ReviewMomentEvent, ReviewPositionEvent } from "@chess-agent/event-protocol";
import { Board, START_FEN } from "./Board.js";
import { Coach } from "./Learning.js";
import { ApiError, requestJson, subscribeEvents, type GameView, type ReviewJob } from "./index.js";

function live(status: string): boolean {
  return status === "started" || status === "created";
}

function storedReview(gameId: string): ReviewJob | undefined {
  try {
    const id = localStorage.getItem("chess-review-job-" + gameId);
    if (id) return { id, status: "queued", progress: 0 };
  } catch { /* Storage can be disabled. The current review remains usable. */ }
}

function rememberReview(gameId: string, jobId?: string) {
  try {
    const key = "chess-review-job-" + gameId;
    if (jobId) localStorage.setItem(key, jobId);
    else localStorage.removeItem(key);
  } catch { /* Storage can be disabled. */ }
}

export function GameWorkspace({ connected, ready, playing, reviewing }: {
  readonly connected: boolean;
  readonly ready: boolean;
  readonly playing: boolean;
  readonly reviewing: boolean;
}) {
  const [game, setGame] = useState<GameView>();
  const [recent, setRecent] = useState<readonly GameView[]>();
  const [listError, setListError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [streamLost, setStreamLost] = useState(false);
  const [color, setColor] = useState<"white" | "black">("white");
  const [flipped, setFlipped] = useState(false);
  const [job, setJob] = useState<ReviewJob>();
  const [ply, setPly] = useState<number>();
  const [moment, setMoment] = useState<ReviewMomentEvent>();
  const [variation, setVariation] = useState(0);
  const [clockReceived, setClockReceived] = useState(0);
  const [now, setNow] = useState(Date.now());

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
        const { gameId, fen, status, moves, drawOffer } = event.payload;
        setGame((current) => {
          if (current?.sessionId !== activeSession || current.id !== gameId || !live(current.status)) return current;
          const revision = moves?.length ?? current.revision;
          if (revision < current.revision) return current;
          return { ...current, fen, revision, drawOffer: drawOffer ?? null, status: status ?? current.status, moves: moves ?? current.moves };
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
    if (jobId === undefined || !game?.id) return;
    const activeJob = jobId;
    const gameId = game.id;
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
        if (reason instanceof ApiError && (reason.status === 403 || reason.status === 404)) {
          rememberReview(gameId);
          setJob(undefined);
          setError("The saved review is unavailable. Run a new review to continue.");
          return;
        }
        setError(reason instanceof Error ? reason.message : "Could not read review progress");
        timer = setTimeout(() => void poll(), 3500);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, game?.id]);

  function openGame(next: GameView) {
    setNotice("");
    setGame(next);
    setJob(live(next.status) ? undefined : storedReview(next.id));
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
    setNotice("");
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Request failed"); }
    finally { setBusy(false); }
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
          {game.moves.length < 2 && <button disabled={busy} onClick={() => {
            if (window.confirm("Abort this game?")) void task(() => changeGame("actions", { action: "abort", revision: game.revision }));
          }}>Abort game</button>}
          {game.mode === "human" && (game.drawOffer && game.drawOffer !== game.orientation ? <>
            <button disabled={busy} onClick={() => void task(() => changeGame("actions", { action: "accept-draw", revision: game.revision }))}>Accept draw</button>
            <button disabled={busy} onClick={() => void task(() => changeGame("actions", { action: "decline-draw", revision: game.revision }))}>Decline draw</button>
          </> : <button disabled={busy || game.drawOffer === game.orientation} onClick={() => void task(() => changeGame("actions", { action: "offer-draw", revision: game.revision }))}>Offer draw</button>)}
          <button className="danger" disabled={busy} onClick={() => {
            if (window.confirm("Resign this game?")) void task(() => changeGame("actions", { action: "resign", revision: game.revision }));
          }}>Resign</button>
        </>}
        {completed && <>
          <button disabled={busy} onClick={() => void task(async () => {
            const { pgn } = await requestJson<{ pgn: string }>(path + "/pgn");
            await navigator.clipboard.writeText(pgn);
            setNotice("PGN copied.");
          })}>Copy PGN</button>
          {game.mode === "human" && <button disabled={busy} onClick={() => void task(async () => {
            await requestJson(path + "/rematch", {});
            setNotice("5+3 rematch invitation sent.");
          })}>Invite to 5+3 rematch</button>}
        </>}
      </div>}
      {notice && <p role="status">{notice}</p>}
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
      {playing && connected && !live(game?.status ?? "") && <PlayLobby busy={busy || !ready} color={color}
        setColor={setColor} task={task} openGame={openGame} />}
      {reviewing && game && live(game.status) && <p>Finish the current game or select a completed game below.</p>}
      {reviewing && completed && <div className="card-actions"><button disabled={busy || jobId !== undefined} onClick={() => void task(async () => {
        const { jobId: id } = await requestJson<{ jobId: string }>("/v1/reviews", { gameId: game.id });
        setMoment(undefined);
        setVariation(0);
        rememberReview(game.id, id);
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
        {position && variation === 0 && <p>{positionSummary(position)}</p>}
        {moment && <div className="card-actions variation-nav">
          <button disabled={variation === 0} onClick={() => setVariation(variation - 1)}>Previous</button>
          <span>{variation === 0 ? "Before the move" : `Best line ${variation}/${moment.bestLine.length}`}</span>
          <button disabled={variation >= moment.bestLine.length} onClick={() => setVariation(variation + 1)}>Next</button>
        </div>}
      </section>}
      {reviewing && job?.status === "succeeded" && <Coach key={job.id} ready={ready}
        context={{ jobId: job.id, ...(position ? { ply: position.ply } : {}),
          ...(position && variation > 0 ? { variationStep: variation } : {}) }} />}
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

function positionSummary({ perspective, score }: ReviewPositionEvent) {
  if (score.type === "mate" && score.value === 0) {
    return `Checkmate · ${perspective === "white" ? "Black" : "White"} wins`;
  }
  const evaluation = score.type === "mate" ? `Mate ${score.value}` : `Evaluation ${(score.value / 100).toFixed(2)}`;
  return `${perspective} to move · ${evaluation}`;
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
  const checkmate = score.type === "mate" && score.value === 0;
  const value = checkmate ? (perspective === "white" ? -2000 : 2000)
    : score.type === "mate" ? Math.sign(whiteScore) * 2000 : whiteScore;
  const blackShare = 50 - 50 * Math.tanh(value / 400);
  const label = checkmate ? "#" : score.type === "mate" ? `M${whiteScore}` : `${whiteScore > 0 ? "+" : ""}${(whiteScore / 100).toFixed(2)}`;
  return <div className="evaluation-bar" aria-label={`Stockfish evaluation for White ${label}`}>
    <div className="evaluation-black" style={{ height: `${blackShare}%` }} />
    <strong>{label}</strong>
  </div>;
}
