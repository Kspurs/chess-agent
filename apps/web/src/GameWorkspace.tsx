import { ReviewSources, type ReviewSource } from "./ReviewSources.js";
import { RetryReview } from "./RetryReview.js";
import { retryMoves } from "./retry-moves.js";
import { ReviewCurve } from "./ReviewCurve.js";
import { summarizeReview } from "./review-summary.js";
import { GradeBadge, MoveGrades, useAnnotations } from "./MoveGrades.js";
import { DeepReview } from "./DeepReview.js";
import { PlayLobby } from "./PlayLobby.js";
import { ArrowRight, ArrowUpDown, BookOpen, ChevronRight, Clock3, Puzzle, UserRound } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChessRules } from "@chess-agent/chess-domain";
import type { PlatformEvent, ReviewMomentEvent } from "@chess-agent/event-protocol";
import { displayEvaluation } from "./evaluation.js";
import { Board, START_FEN } from "./Board.js";
import { Coach } from "./Learning.js";
import { ApiError, requestJson, subscribeEvents, type GameView, type ReviewJob } from "./index.js";

const gameLabels: Record<string, string> = {
  created: "等待接受", started: "进行中", checkmate: "将死", stalemate: "逼和",
  draw: "和棋", resigned: "认输", aborted: "已中止", finished: "已结束"
};
const jobLabels = { queued: "排队中", running: "分析中", succeeded: "已完成", failed: "分析失败", cancelled: "已取消" };
const moveLabels = { inaccuracy: "不精确", mistake: "失误", blunder: "严重失误" };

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

export function GameWorkspace({ connected, ready, playing, reviewing, chessCom }: {
  readonly chessCom: string | undefined;
  readonly connected: boolean;
  readonly ready: boolean;
  readonly playing: boolean;
  readonly reviewing: boolean;
}) {
  const boardPanel = useRef<HTMLDivElement>(null);
  const [online, setOnline] = useState<GameView>();
  const [imported, setImported] = useState<GameView>();
  const [choice, setChoice] = useState<ReviewSource>();
  const source = choice ?? (!connected && chessCom ? "chesscom" : "lichess");
  const game = reviewing && source !== "lichess" ? imported : online;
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

  const sessionId = online?.sessionId;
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
        setOnline((current) => {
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
        setOnline((current) => current?.id === gameId && current.sessionId === sessionId
          ? { ...current, clock: { whiteMs, blackMs, running } } : current);
      }
      if (event.type === "game.completed") {
        const { gameId, result } = event.payload;
        setOnline((current) => current?.id === gameId && current.sessionId === sessionId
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
    if (!reviewing || jobId === undefined || !game?.id) return;
    const activeJob = jobId;
    const gameId = game.id;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await requestJson<ReviewJob>(`/v1/reviews/${encodeURIComponent(activeJob)}`, undefined, controller.signal);
        if (controller.signal.aborted) return;
        setJob(next);
        if (next.status === "succeeded" && next.result) {
          const first = next.result.criticalMoments.find(m => m.playedMove !== m.bestMove);
          const initialPly = first?.ply ?? next.result.positions?.[1]?.ply ?? 0;
          setPly((selected) => selected ?? initialPly);
        }
        setError("");
        if (next.status === "queued" || next.status === "running") timer = setTimeout(() => void poll(), 900);
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && (reason.status === 403 || reason.status === 404)) {
          rememberReview(gameId);
          setJob(undefined);
          setError("保存的复盘已失效，请重新复盘。");
          return;
        }
        setError(reason instanceof Error ? reason.message : "未能获取复盘进度");
        timer = setTimeout(() => void poll(), 3500);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, game?.id, reviewing]);

  function resetReview(next?: GameView) {
    setNotice("");
    setError("");
    setJob(next && !live(next.status) ? storedReview(next.id) : undefined);
    setPly(undefined);
    setMoment(undefined);
    setVariation(0);
    setFlipped(false);
  }

  function openGame(next: GameView) {
    resetReview(next);
    if (next.imported) {
      setImported(next);
      revealBoard();
      return;
    }
    setChoice("lichess");
    setImported(undefined);
    setOnline(next);
    setClockReceived(Date.now());
    setNow(Date.now());
    setStreamLost(false);
  }

  async function task(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "请求失败"); }
    finally { setBusy(false); }
  }

  async function startReview(gameId: string) {
    setBusy(true);
    setError("");
    try {
      const info = game?.imported;
      const { jobId: id } = info
        ? await requestJson<{ jobId: string }>("/v1/review-imports/start", {
            id: gameId, source: info.source, color: game?.orientation, username: info.username,
            ...(info.source === "pgn" ? { pgn: info.pgn } : {})
          })
        : await requestJson<{ jobId: string }>("/v1/reviews", { gameId });
      setMoment(undefined);
      setVariation(0);
      setPly(undefined);
      rememberReview(gameId, id);
      setJob({ id, status: "queued", progress: 0 });
      return id;
    } finally { setBusy(false); }
  }

  const path = game === undefined ? "" : `/v1/games/${encodeURIComponent(game.id)}`;
  async function changeGame(endpoint: string, data: object) {
    const next = await requestJson<GameView>(`${path}/${endpoint}`, data);
    setOnline((current) => {
      if (current?.id !== next.id || next.revision < current.revision || (!live(current.status) && live(next.status))) return current;
      return { ...current, ...next };
    });
  }

  const moments = job?.result?.criticalMoments.filter(m => m.playedMove !== m.bestMove) ?? [];
  const positions = job?.result?.positions ?? [];
  const position = positions.find((entry) => entry.ply === ply);
  const evaluation = reviewing && position && variation === 0 ? displayEvaluation(position) : undefined;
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
  const annotations = useAnnotations(game?.moves, reviewing && completed ? job?.result : undefined);
  const summary = useMemo(() => annotations && game && job?.result
    ? summarizeReview(game.moves, job.result.positions ?? [], annotations) : undefined, [game, job, annotations]);
  const exercises = useMemo(() => annotations && game && job?.result
    ? retryMoves(game.moves, job.result.positions ?? [], annotations).filter(item => item.before.perspective === game.orientation)
    : [], [game, job, annotations]);
  const history = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = history.current;
    const active = list?.querySelector("button.active");
    if (!list || !active) return;
    const offset = active.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (offset < 0 || offset + active.clientHeight > list.clientHeight) list.scrollTop += offset - list.clientHeight / 2;
  }, [historyPly, annotations]);

  function revealBoard() {
    const board = boardPanel.current;
    if (board && board.getBoundingClientRect().top < 0) board.scrollIntoView({ block: "start" });
  }

  function selectMove(target: number) {
    setPly(target);
    setMoment(undefined);
    setVariation(0);
  }
  const clock = game?.clock;
  const bottom = flipped ? (boardColor === "white" ? "black" : "white") : boardColor;
  const board = <Board key={game?.id ?? "initial"} fen={fen} lastMove={lastMove}
    bestMove={reviewing && variation === 0 ? position?.bestMove : undefined}
    grade={historyPly && !moment ? annotations?.[historyPly - 1]?.grade : undefined}
    orientation={bottom}
    onMove={canMove ? (move) => void task(() => changeGame("moves", { move, revision: game.revision })) : undefined} />;
  function clockLabel(side: "white" | "black") {
    if (!clock) return "";
    const elapsed = game?.status === "started" && clock.running === side ? Math.max(0, now - clockReceived) : 0;
    const seconds = Math.max(0, Math.ceil(((side === "white" ? clock.whiteMs : clock.blackMs) - elapsed) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  function player(side: "white" | "black") {
    const current = game?.status === "started" && !reviewing && clock?.running === side;
    const playerName = game?.imported?.[side];
    return <div className="player">
      <span className={"player-icon " + side}><UserRound size={19} /></span>
      <b className="review-player">{playerName || (side === "white" ? "白方" : "黑方")}</b>
      {game && <small>{game.orientation === side ? "我" : game.mode === "computer" ? "Lichess 电脑" : "对手"}</small>}
      {clock && !reviewing && <span className={current ? "clock running" : "clock"}><Clock3 size={16} />{clockLabel(side)}</span>}
    </div>;
  }
  return <section className="workspace game-workspace">
    <div ref={boardPanel} className="board-panel">
      {player(bottom === "white" ? "black" : "white")}
      {evaluation ? <div className="board-stage">
        <div className="evaluation-bar" aria-label={`Stockfish 白方评分 ${evaluation.label}`}>
          <div className="evaluation-black" style={{ height: `${evaluation.blackShare}%`, [bottom === "black" ? "bottom" : "top"]: 0 }} />
          <strong>{evaluation.label}</strong>
        </div>
        {board}
      </div> : board}
      {player(bottom)}
      {reviewing && moment && <div className="card-actions variation-nav">
        <button disabled={variation === 0} onClick={() => setVariation(variation - 1)}>上一步</button>
        <span>{variation === 0 ? `${Math.ceil(moment.ply / 2)}${moment.ply % 2 ? "." : "..."} ${moveLabel(moment.fenBefore, moment.playedMove)} 落子前` : `最佳变化 ${variation}/${moment.bestLine.length}`}</span>
        <button disabled={variation >= moment.bestLine.length} onClick={() => setVariation(variation + 1)}>下一步</button>
      </div>}
      {game && <div className="game-actions">
        {!reviewing && game.status === "created" && <button disabled={busy} onClick={() => void task(() => changeGame("actions", { action: "cancel" }))}>取消挑战</button>}
        {!reviewing && game.status === "started" && <>
          {game.moves.length < 2 && <button disabled={busy} onClick={() => {
            if (window.confirm("确认中止对局？")) void task(() => changeGame("actions", { action: "abort", revision: game.revision }));
          }}>中止对局</button>}
          {game.mode === "human" && (game.drawOffer && game.drawOffer !== game.orientation ? <>
            <button disabled={busy} onClick={() => void task(() => changeGame("actions", { action: "accept-draw", revision: game.revision }))}>接受和棋</button>
            <button disabled={busy} onClick={() => void task(() => changeGame("actions", { action: "decline-draw", revision: game.revision }))}>拒绝和棋</button>
          </> : <button disabled={busy || game.drawOffer === game.orientation} onClick={() => void task(() => changeGame("actions", { action: "offer-draw", revision: game.revision }))}>提和</button>)}
          <button className="danger" disabled={busy} onClick={() => {
            if (window.confirm("确认认输？")) void task(() => changeGame("actions", { action: "resign", revision: game.revision }));
          }}>认输</button>
        </>}
        {completed && <>
          <button disabled={busy} onClick={() => void task(async () => {
            const { pgn } = game.imported ?? await requestJson<{ pgn: string }>(path + "/pgn");
            await navigator.clipboard.writeText(pgn);
            setNotice("已复制 PGN。");
          })}>复制 PGN</button>
          {!game.imported && game.mode === "human" && <button disabled={busy} onClick={() => void task(async () => {
            await requestJson(path + "/rematch", {});
            setNotice("已发送 5+3 再战邀请。");
          })}>再战一局 · 5+3</button>}
        </>}
      </div>}
      {notice && <p role="status">{notice}</p>}
      {game && <p className="feature-status" role="status">{game.status === "created" ? "等待对方接受挑战。" : `${game.imported ? (game.imported.source === "pgn" ? "PGN" : "Chess.com") : "棋局 " + game.id} · ${gameLabels[game.status] ?? game.status}${live(game.status) ? "" : ` · ${game.result}`}`}</p>}
      {streamLost && game && live(game.status) && <p role="status">正在重新连接棋局…</p>}
    </div>
    <div className="feature-panel">
      <div className="page-title">
        <h1>{reviewing ? "对局复盘" : "在线对弈"}</h1>
        <button onClick={() => setFlipped(!flipped)}><ArrowUpDown size={15} />翻转棋盘</button>
      </div>
      {reviewing && <ReviewSources source={source} linked={chessCom} busy={busy || !ready} current={game}
        choose={key => {
          setChoice(key);
          setImported(undefined);
          resetReview(key === "lichess" ? online : undefined);
        }} open={openGame} />}
      {summary && (exercises.length
        ? <RetryReview key={"retry-" + job?.id} exercises={exercises} startPly={moment?.ply ?? historyPly ?? 0} />
        : <small>本局暂无可重试的我方失误。</small>)}
      {summary && game && <ReviewCurve key={"curve-" + game.id} moves={game.moves} points={summary.points}
        ply={historyPly ?? 0} select={selectMove} reveal={revealBoard} />}
      {game && game.moves.length > 0 && <div ref={history} className={annotations ? "move-history graded" : "move-history"} aria-label="着法记录">
        {Array.from({ length: Math.ceil(game.moves.length / 2) }, (_, index) => <div key={index}>
          <span>{index + 1}.</span>
          {game.moves.slice(index * 2, index * 2 + 2).map((move, indexInTurn) => {
            const movePly = index * 2 + indexInTurn + 1;
            const mark = annotations?.[movePly - 1];
            return <button key={movePly} className={historyPly === movePly ? "active" : ""} disabled={!reviewing || !completed}
              onClick={() => selectMove(movePly)}>{move.san}{mark && <GradeBadge grade={mark.grade} />}</button>;
          })}
        </div>)}
      </div>}
      {annotations && summary && game && job?.result && <MoveGrades summary={summary} annotations={annotations} moves={game.moves}
        report={job.result} ply={moment?.ply ?? historyPly ?? 0} select={selectMove} />}
      {!connected && (!reviewing || source === "lichess") && <div className="connect-panel">
        <h2>{reviewing ? "从最近的棋局开始" : "连接 Lichess 开始对弈"}</h2>
        <p>{reviewing ? "同步已结束的对局，查看 Stockfish 评分、最佳着法和 AI 教练的讲解。" : "向好友发出挑战、匹配随机棋友，或选择不同等级的电脑对手。"}</p>
        <a href="#accounts" className="primary">连接 Lichess <ArrowRight size={16} /></a>
        <a href="#puzzles"><Puzzle size={17} />战术训练<ChevronRight size={16} /></a>
        <a href="#openings"><BookOpen size={17} />开局学习<ChevronRight size={16} /></a>
      </div>}
      {playing && connected && !live(game?.status ?? "") && <PlayLobby busy={busy || !ready} color={color}
        setColor={setColor} task={task} openGame={openGame} />}
      {reviewing && game && live(game.status) && <p>请先结束当前对局，或从下方选择一盘已结束的棋局。</p>}
      {reviewing && completed && <DeepReview key={game.id} job={job} busy={busy}
        pgn={game.imported?.source === "pgn"} start={() => startReview(game.id)} selected={moment?.ply} select={(target) => {
          const entry = moments.find(item => item.ply === target);
          if (!entry) return;
          setMoment(entry);
          setPly(entry.ply - 1);
          setVariation(0);
          revealBoard();
        }} />}
      {reviewing && job && !job.result && <section className="analysis-progress">
        <div><strong>Stockfish</strong><span>{job.error?.message ?? `${jobLabels[job.status]} · ${job.progress}%`}</span></div>
        <progress value={job.progress} max="100" />
      </section>}
      {reviewing && job?.result && <section className="learning-card review-card">
        <strong>关键时刻</strong>
        {moments.length === 0 && <p>本局未发现明显失误。</p>}
        <div className="moment-list">
          {moments.map((entry) => <button key={entry.ply} onClick={() => { setMoment(entry); setPly(entry.ply - 1); setVariation(0); }}>
            <span>{Math.ceil(entry.ply / 2)}{entry.ply % 2 === 0 ? "..." : "."}</span>
            <strong>{moveLabels[entry.classification]}</strong>
            <small>{moveLabel(entry.fenBefore, entry.playedMove)} → {moveLabel(entry.fenBefore, entry.bestMove)}</small>
          </button>)}
        </div>
        {evaluation && <p>{evaluation.summary}</p>}
      </section>}
      {reviewing && job?.status === "succeeded" && <Coach key={job.id} ready={ready}
        context={{ jobId: job.id, ...(position ? { ply: position.ply } : {}),
          ...(position && variation > 0 ? { variationStep: variation } : {}) }} />}
      {error && <p className="error" role="alert">{error}</p>}
      {connected && (!reviewing || source === "lichess") && <section className="recent-games">
        <div className="card-actions"><h2>最近对局</h2><button disabled={busy} onClick={() => void task(async () => {
          const { items } = await requestJson<{ items: GameView[] }>("/v1/games");
          setRecent(items);
          setListError("");
        })}>刷新棋局</button></div>
        {listError && <p role="alert">{listError}</p>}
        {recent?.length === 0 && <p>暂无近期对局。</p>}
        {recent?.filter((entry) => !reviewing || !live(entry.status)).map((entry) => <button key={entry.id} disabled={busy || entry.id === game?.id}
          onClick={() => void task(async () => openGame(await requestJson<GameView>(`/v1/games/${encodeURIComponent(entry.id)}/session`, {})))}>
          <span>{entry.id}</span><span>{entry.mode === "computer" ? "电脑" : "棋友"} · {gameLabels[entry.status] ?? entry.status} · {entry.result}</span>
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
