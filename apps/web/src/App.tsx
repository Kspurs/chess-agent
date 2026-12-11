import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { Chessboard } from "react-chessboard";
import { ChessRules } from "@chess-agent/chess-domain";
import type { PlatformEvent, ReviewMomentEvent, ReviewPositionEvent } from "@chess-agent/event-protocol";
import { analyzePosition, loadEventSnapshot, runAgent, submitPuzzleMove, subscribeEvents } from "./index.js";
import "./styles.css";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

interface ChatMessage { readonly role: "user" | "agent"; readonly text: string }
interface PuzzleView { readonly id: string; readonly rating: number; readonly themes: readonly string[]; readonly feedback?: string; readonly complete?: boolean; readonly solved?: boolean }
interface ReviewView { readonly id: string; readonly moments: readonly ReviewMomentEvent[]; readonly positions: readonly ReviewPositionEvent[] }
interface DisplayMove { readonly san: string; readonly uci: string }
interface PendingPromotion { readonly from: string; readonly to: string; readonly moves: ReturnType<ChessRules["legalMoves"]> }

export function App() {
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState<{ lichessConnected: boolean; username?: string }>({ lichessConnected: false });
  const [sessionId, setSessionId] = useState<string>();
  const [messages, setMessages] = useState<ChatMessage[]>([
    { role: "agent", text: "Ready when you are. Start a game, review one, or ask for a puzzle." }
  ]);
  const [fen, setFen] = useState(START_FEN);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [puzzleBusy, setPuzzleBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [puzzle, setPuzzle] = useState<PuzzleView>();
  const [review, setReview] = useState<ReviewView>();
  const [activeGameId, setActiveGameId] = useState<string>();
  const [gameStatus, setGameStatus] = useState<string>();
  const [lastMove, setLastMove] = useState<string>();
  const [selectedSquare, setSelectedSquare] = useState<string>();
  const [orientation, setOrientation] = useState<"white" | "black">("white");
  const [moveHistory, setMoveHistory] = useState<readonly DisplayMove[]>([]);
  const [clock, setClock] = useState<{ whiteMs: number; blackMs: number; running: "white" | "black" | null }>();
  const [pendingPromotion, setPendingPromotion] = useState<PendingPromotion>();
  const [analysis, setAnalysis] = useState<{ jobId: string; progress: number; error?: string }>();
  const [selectedMoment, setSelectedMoment] = useState<ReviewMomentEvent>();
  const [selectedPly, setSelectedPly] = useState<number>();
  const [onDemandAnalysis, setOnDemandAnalysis] = useState<ReviewPositionEvent>();
  const [variationIndex, setVariationIndex] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const lastEventSequenceRef = useRef(0);
  const lastEventSessionRef = useRef<string | undefined>(undefined);
  const analysisRequestRef = useRef(0);
  const legalMoves = useMemo(() => {
    try { return new ChessRules(fen).legalMoves(); } catch { return []; }
  }, [fen]);
  const legalTargets = new Set(legalMoves.filter(({ from }) => from === selectedSquare).map(({ to }) => to));
  const squareStyles = useMemo(() => boardSquareStyles(selectedSquare, legalTargets, lastMove), [selectedSquare, legalTargets, lastMove]);
  const reviewedPosition = useMemo(
    () => selectedPly === undefined
      ? undefined
      : review?.positions.find((position) => position.ply === selectedPly) ?? (onDemandAnalysis?.ply === selectedPly ? onDemandAnalysis : undefined),
    [review, selectedPly, onDemandAnalysis]
  );
  const evaluation = reviewedPosition === undefined ? undefined : whiteEvaluation(reviewedPosition);
  const engineArrows = reviewedPosition?.bestMove === undefined ? [] : [{
    startSquare: reviewedPosition.bestMove.slice(0, 2),
    endSquare: reviewedPosition.bestMove.slice(2, 4),
    color: "#9fca45"
  }];

  useEffect(() => {
    void (async () => {
      try {
        const login = await fetch("/v1/local/session", { method: "POST" });
        if (!login.ok) throw new Error("Local setup is unavailable");
        const response = await fetch("/v1/connection");
        if (!response.ok) throw new Error("Could not read connection status");
        setConnection(await response.json() as { lichessConnected: boolean; username?: string });
        setReady(true);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Local setup failed");
      }
    })();
  }, []);

  useEffect(() => {
    if (sessionId === undefined || !ready) return;
    const controller = new AbortController();
    void subscribeEvents(sessionId, applyPlatformEvent, controller.signal, lastEventSequenceRef.current).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Event stream disconnected");
    });
    return () => controller.abort();
  }, [sessionId, ready]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);

  async function sendMessage(rawMessage: string): Promise<void> {
    const message = rawMessage.trim();
    if (!message || !ready || busy) return;
    setInput("");
    setError(undefined);
    setMessages((current) => [...current, { role: "user", text: message }]);
    setBusy(true);
    try {
      const response = await runAgent(message, sessionId);
      if (response.sessionId !== lastEventSessionRef.current) {
        lastEventSessionRef.current = response.sessionId;
        lastEventSequenceRef.current = 0;
      }
      setSessionId(response.sessionId);
      for (const event of await loadEventSnapshot(response.sessionId, lastEventSequenceRef.current)) applyPlatformEvent(event);
      setMessages((current) => [...current, { role: "agent", text: response.result.message }]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    await sendMessage(input);
  }

  function playMove(from: string, to: string): void {
    const candidates = legalMoves.filter((move) => move.from === from && move.to === to);
    if (candidates.length > 1) {
      setPendingPromotion({ from, to, moves: candidates });
      return;
    }
    const move = candidates[0];
    if (move !== undefined) commitBoardMove(move.uci);
  }

  function commitBoardMove(uci: string): void {
    if (puzzle !== undefined) {
      void applyPuzzleMove(uci);
      return;
    }
    applyLocalMove(uci);
  }

  async function applyPuzzleMove(uci: string): Promise<void> {
    if (puzzle === undefined || puzzleBusy || puzzle.complete) return;
    setPuzzleBusy(true);
    setError(undefined);
    try {
      const result = await submitPuzzleMove(puzzle.id, uci);
      setFen(result.fen);
      setLastMove(result.opponentMove ?? uci);
      setSelectedSquare(undefined);
      setPuzzle((current) => current === undefined ? current : {
        ...current,
        feedback: result.message,
        complete: result.complete,
        solved: result.complete && result.correct
      });
      setMessages((current) => [...current, { role: "agent", text: result.message }]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Puzzle move failed");
    } finally {
      setPuzzleBusy(false);
    }
  }

  function applyLocalMove(uci: string): void {
    try {
      const rules = new ChessRules(fen);
      const played = rules.makeMove(uci);
      setFen(played.fenAfter);
      setLastMove(played.uci);
      setMoveHistory((current) => [...current, { san: played.san, uci: played.uci }]);
      setSelectedSquare(undefined);
      setError(undefined);
    } catch {
      setError("Illegal move in the current position.");
    }
  }

  function applyPlatformEvent(event: PlatformEvent): void {
    if (event.sessionId !== lastEventSessionRef.current) {
      lastEventSessionRef.current = event.sessionId;
      lastEventSequenceRef.current = 0;
    }
    if (event.sequence <= lastEventSequenceRef.current) return;
    lastEventSequenceRef.current = event.sequence;
    if (event.type === "board.position_changed") {
      setFen(event.payload.fen);
      setActiveGameId(event.payload.gameId);
      setLastMove(event.payload.lastMove);
      if (event.payload.moves !== undefined) setMoveHistory(event.payload.moves);
      if (event.payload.orientation !== undefined) setOrientation(event.payload.orientation);
      if (event.payload.status !== undefined) setGameStatus(event.payload.status);
      setSelectedSquare(undefined);
      setSelectedPly(undefined);
      setSelectedMoment(undefined);
      setOnDemandAnalysis(undefined);
      setReview(undefined);
    }
    if (event.type === "game.clock_changed") setClock(event.payload);
    if (event.type === "game.completed") setGameStatus("finished");
    if (event.type === "analysis.progress") {
      setAnalysis({ jobId: event.payload.jobId, progress: event.payload.progress });
      if (event.payload.progress < 100) {
        setReview(undefined);
        setSelectedMoment(undefined);
        setSelectedPly(undefined);
        setOnDemandAnalysis(undefined);
      }
    }
    if (event.type === "analysis.failed") setAnalysis({ jobId: event.payload.jobId, progress: 100, error: event.payload.message });
    if (event.type === "analysis.completed") setAnalysis({ jobId: event.payload.jobId, progress: 100 });
    if (event.type === "puzzle.started") {
      setFen(event.payload.fen);
      setPuzzle({ id: event.payload.puzzleId, rating: event.payload.rating, themes: event.payload.themes });
      setMoveHistory([]);
      setLastMove(undefined);
      setReview(undefined);
      setSelectedPly(undefined);
      setSelectedMoment(undefined);
      setOnDemandAnalysis(undefined);
    }
    if (event.type === "puzzle.feedback") {
      setPuzzle((current) => current === undefined ? current : { ...current, feedback: event.payload.message });
      setMessages((current) => [...current, { role: "agent", text: event.payload.message }]);
    }
    if (event.type === "review.completed") {
      setReview({ id: event.payload.reviewId, moments: event.payload.criticalMoments, positions: event.payload.positions ?? [] });
    }
  }

  function selectBoardSquare(square: string): void {
    if (busy || !ready) return;
    if (selectedSquare === undefined) {
      if (legalMoves.some(({ from }) => from === square)) setSelectedSquare(square);
      return;
    }
    if (selectedSquare === square) {
      setSelectedSquare(undefined);
      return;
    }
    if (legalMoves.some(({ from, to }) => from === selectedSquare && to === square)) {
      const from = selectedSquare;
      setSelectedSquare(undefined);
      playMove(from, square);
      return;
    }
    setSelectedSquare(legalMoves.some(({ from }) => from === square) ? square : undefined);
  }

  function openMoment(moment: ReviewMomentEvent): void {
    setSelectedMoment(moment);
    setSelectedPly(moment.ply - 1);
    setVariationIndex(0);
    setFen(moment.fenBefore);
    setLastMove(moveHistory[moment.ply - 2]?.uci);
    if (!review?.positions.some((position) => position.ply === moment.ply - 1)) {
      requestPositionAnalysis(moment.ply - 1, moment.fenBefore);
    }
  }

  function requestPositionAnalysis(ply: number, positionFen: string): void {
    const request = ++analysisRequestRef.current;
    setOnDemandAnalysis(undefined);
    void analyzePosition(positionFen).then((result) => {
      if (analysisRequestRef.current === request) setOnDemandAnalysis({ ...result, ply });
    }).catch((reason: unknown) => {
      if (analysisRequestRef.current === request) setError(reason instanceof Error ? reason.message : "Stockfish analysis failed");
    });
  }

  function showGamePly(ply: number): void {
    try {
      const analyzed = review?.positions.find((position) => position.ply === ply);
      let positionFen: string;
      if (analyzed !== undefined) {
        positionFen = analyzed.fen;
      } else {
        const rules = new ChessRules(START_FEN);
        for (const move of moveHistory.slice(0, ply)) rules.makeMove(move.uci);
        positionFen = rules.state().fen;
      }
      setFen(positionFen);
      setLastMove(moveHistory[ply - 1]?.uci);
      setSelectedPly(ply);
      setSelectedMoment(undefined);
      setVariationIndex(0);
      setSelectedSquare(undefined);
      setError(undefined);
      if (analyzed === undefined) requestPositionAnalysis(ply, positionFen);
    } catch {
      setError("Could not reconstruct this position from the move history.");
    }
  }

  function showVariationPly(index: number): void {
    if (selectedMoment === undefined) return;
    const rules = new ChessRules(selectedMoment.fenBefore);
    for (const move of selectedMoment.bestLine.slice(0, index)) rules.makeMove(move);
    setVariationIndex(index);
    setFen(rules.state().fen);
    setLastMove(index === 0 ? moveHistory[selectedMoment.ply - 2]?.uci : selectedMoment.bestLine[index - 1]);
    setSelectedPly(index === 0 ? selectedMoment.ply - 1 : undefined);
  }

  async function connectLichess(): Promise<void> {
    setError(undefined);
    try {
      const response = await fetch("/v1/oauth/lichess/start");
      if (!response.ok) throw new Error("Could not start Lichess connection");
      const body = await response.json() as { authorizationUrl: string };
      window.location.assign(body.authorizationUrl);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not connect Lichess");
    }
  }

  function sendSuggestion(message: string): void {
    setInput(message);
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div><span className="mark">♞</span><strong>Chess Agent</strong></div>
        <div className="account"><span className="connection">{connection.lichessConnected ? `Lichess: ${connection.username ?? "connected"}` : ready ? "Lichess not connected" : "Starting local session…"}</span><button onClick={() => void connectLichess()} disabled={!ready}>{connection.lichessConnected ? "Reconnect" : "Connect Lichess"}</button></div>
      </header>
      <section className="workspace">
        <div className="board-panel">
          {clock && <div className="clock-row">
            <span className={clock.running === "black" ? "running" : ""}>Black {formatClock(clock.blackMs)}</span>
            <button onClick={() => setOrientation((value) => value === "white" ? "black" : "white")}>Flip board</button>
            <span className={clock.running === "white" ? "running" : ""}>White {formatClock(clock.whiteMs)}</span>
          </div>}
          <div className="board-stage">
            <div className="evaluation-bar" aria-label={evaluation === undefined ? "No Stockfish evaluation" : `Stockfish evaluation ${formatEvaluation(evaluation)}`}>
              <div className="evaluation-black" style={{ height: `${evaluationFill(evaluation)}%` }} />
              <strong>{evaluation === undefined ? "—" : formatEvaluation(evaluation)}</strong>
            </div>
            <div className="board-frame" aria-label="Chess board">
              <Chessboard options={{
              id: "chess-agent-board",
              position: fen,
              boardOrientation: orientation,
              showNotation: true,
              animationDurationInMs: 180,
              boardStyle: { width: "100%", aspectRatio: "1 / 1", borderRadius: 8, overflow: "hidden", boxShadow: "0 24px 70px #0008" },
              lightSquareStyle: { backgroundColor: "#d8d2b2" },
              darkSquareStyle: { backgroundColor: "#71805b" },
              squareStyles,
              arrows: engineArrows,
              allowDrawingArrows: false,
              clearArrowsOnClick: false,
              clearArrowsOnPositionChange: false,
              allowDragging: ready && !busy && !puzzleBusy && !puzzle?.complete && selectedPly === undefined,
              canDragPiece: ({ square }) => square !== null && legalMoves.some(({ from }) => from === square),
              onPieceDrop: ({ sourceSquare, targetSquare }) => {
                setSelectedSquare(undefined);
                if (targetSquare === null || sourceSquare === targetSquare) return false;
                if (!legalMoves.some(({ from, to }) => from === sourceSquare && to === targetSquare)) return false;
                playMove(sourceSquare, targetSquare);
                return true;
              },
              onPieceDrag: ({ square }) => {
                if (square !== null) setSelectedSquare(square);
              },
              onPieceDragCancel: () => setSelectedSquare(undefined),
              onSquareClick: ({ square }) => {
                if (selectedPly === undefined && !puzzleBusy && !puzzle?.complete) selectBoardSquare(square);
              }
            }} />
            </div>
          </div>
          {reviewedPosition && <div className="engine-position-meta">
            <span>Stockfish depth {reviewedPosition.depth}</span>
            <span>Best {reviewedPosition.bestMove === undefined ? "—" : moveSan(reviewedPosition.fen, reviewedPosition.bestMove)}</span>
          </div>}
          {pendingPromotion && <div className="promotion-picker" role="dialog" aria-label="Choose promotion piece">
            <span>Promote to</span>
            {pendingPromotion.moves.map((move) => <button key={move.uci} onClick={() => { setPendingPromotion(undefined); commitBoardMove(move.uci); }}>{move.promotion?.toUpperCase()}</button>)}
            <button onClick={() => setPendingPromotion(undefined)}>Cancel</button>
          </div>}
          {analysis && <section className="analysis-progress">
            <div><strong>Stockfish review</strong><span>{analysis.error ?? `${analysis.progress}%`}</span></div>
            <progress value={analysis.progress} max="100" />
          </section>}
          <div className="position-meta"><span>Current position</span><code>{fen}</code></div>
          {moveHistory.length > 0 && <div className="move-history" aria-label="Move history">
            {Array.from({ length: Math.ceil(moveHistory.length / 2) }, (_, index) => <div key={index}>
              <span>{index + 1}.</span>
              <button className={selectedPly === index * 2 + 1 ? "active" : ""} onClick={() => showGamePly(index * 2 + 1)}>{moveHistory[index * 2]?.san}</button>
              {moveHistory[index * 2 + 1] === undefined
                ? <span />
                : <button className={selectedPly === index * 2 + 2 ? "active" : ""} onClick={() => showGamePly(index * 2 + 2)}>{moveHistory[index * 2 + 1]?.san}</button>}
            </div>)}
          </div>}
          {activeGameId && <div className="game-actions">
            {gameStatus === "created" && <button onClick={() => void sendMessage(`Cancel challenge ${activeGameId}`)} disabled={busy}>Cancel challenge</button>}
            {gameStatus === "started" && <><button onClick={() => void sendMessage(`Offer a draw in game ${activeGameId}`)} disabled={busy}>Offer draw</button><button onClick={() => void sendMessage(`Accept the draw offer in game ${activeGameId}`)} disabled={busy}>Accept draw</button><button onClick={() => void sendMessage(`Decline the draw offer in game ${activeGameId}`)} disabled={busy}>Decline</button></>}
            {gameStatus === "started" && <button className="danger" onClick={() => { if (window.confirm("Resign this game?")) void sendMessage(`Resign game ${activeGameId}`); }} disabled={busy}>Resign</button>}
            {gameStatus !== undefined && gameStatus !== "created" && gameStatus !== "started" && <button onClick={() => void sendMessage(`Request a rematch for game ${activeGameId}`)} disabled={busy}>Rematch</button>}
          </div>}
          {puzzle && <section className={`learning-card puzzle-card${puzzle.solved ? " puzzle-success" : puzzle.complete ? " puzzle-failed" : ""}`}>
            <div><strong>Puzzle {puzzle.rating}</strong><span>{puzzle.themes.join(" · ")}</span></div>
            {puzzleBusy && <p>Checking move…</p>}
            {puzzle.feedback && <p role="status">{puzzle.solved ? "✓ " : ""}{puzzle.feedback}</p>}
            <div className="card-actions">
              {puzzle.complete
                ? <button onClick={() => sendSuggestion("Give me another puzzle")}>Next puzzle</button>
                : <><button onClick={() => sendSuggestion("Give me a small hint for this puzzle")}>Small hint</button><button onClick={() => sendSuggestion("Give me a stronger hint for this puzzle")}>Stronger hint</button></>}
            </div>
          </section>}
          {review && <section className="learning-card review-card">
            <div><strong>Critical moments</strong><span>{review.moments.length} selected</span></div>
            <div className="moment-list">
              {review.moments.map((moment) => <button key={moment.ply} onClick={() => openMoment(moment)}>
                <span>Move {Math.ceil(moment.ply / 2)}{moment.ply % 2 === 0 ? "…" : ""}</span>
                <strong>{moment.classification}</strong>
                <small>{moveSan(moment.fenBefore, moment.playedMove)} → {moment.bestMove === undefined ? "—" : moveSan(moment.fenBefore, moment.bestMove)} · {(moment.lossCentipawns / 100).toFixed(1)}</small>
              </button>)}
            </div>
            {selectedMoment && <div className="variation-nav">
              <button disabled={variationIndex === 0} onClick={() => showVariationPly(variationIndex - 1)}>Previous</button>
              <span>{variationIndex === 0 ? "Position before the mistake" : `Best line ${variationIndex}/${selectedMoment.bestLine.length}`}</span>
              <button disabled={variationIndex >= selectedMoment.bestLine.length} onClick={() => showVariationPly(variationIndex + 1)}>Next</button>
            </div>}
          </section>}
        </div>
        <div className="chat-panel">
          <div className="messages" aria-live="polite">
            {messages.map((message, index) => <div key={index} className={`message ${message.role}`}>{message.text}</div>)}
            {busy && <div className="message agent thinking">Thinking…</div>}
            <div ref={messagesEndRef} />
          </div>
          {error && <div className="error">{error}</div>}
          <form onSubmit={(event) => void submit(event)}>
            <input value={input} onChange={(event) => setInput(event.target.value)} placeholder="Start a game, review my last game…" aria-label="Message" />
            <button disabled={busy || !input.trim() || !ready}>Send</button>
          </form>
        </div>
      </section>
    </main>
  );
}

function formatClock(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

function moveSan(fen: string, move: string): string {
  try { return new ChessRules(fen).makeMove(move).san; } catch { return move; }
}

function boardSquareStyles(selectedSquare: string | undefined, legalTargets: ReadonlySet<string>, lastMove: string | undefined): Record<string, CSSProperties> {
  const styles: Record<string, CSSProperties> = {};
  if (lastMove !== undefined) {
    for (const square of [lastMove.slice(0, 2), lastMove.slice(2, 4)]) {
      if (/^[a-h][1-8]$/u.test(square)) {
        styles[square] = { ...styles[square], background: "linear-gradient(135deg, #e6ce5870, #e6ce5840)" };
      }
    }
  }
  if (selectedSquare !== undefined) {
    styles[selectedSquare] = {
      ...styles[selectedSquare],
      boxShadow: "inset 0 0 0 4px #c4e873"
    };
  }
  for (const square of legalTargets) {
    styles[square] = {
      ...styles[square],
      background: styles[square]?.background ?? "radial-gradient(circle, #26371f88 0 18%, transparent 20%)",
      boxShadow: `${styles[square]?.boxShadow ?? ""}${styles[square]?.boxShadow === undefined ? "" : ", "}inset 0 0 0 999px #b7d26c1f`
    };
  }
  return styles;
}

function whiteEvaluation(position: ReviewPositionEvent): { readonly type: "centipawn" | "mate"; readonly value: number } {
  return {
    type: position.score.type,
    value: position.perspective === "white" ? position.score.value : -position.score.value
  };
}

function formatEvaluation(score: { readonly type: "centipawn" | "mate"; readonly value: number }): string {
  if (score.type === "mate") return `${score.value >= 0 ? "+" : "-"}M${Math.abs(score.value)}`;
  const pawns = score.value / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(1)}`;
}

function evaluationFill(score: { readonly type: "centipawn" | "mate"; readonly value: number } | undefined): number {
  if (score === undefined) return 50;
  const centipawns = score.type === "mate" ? Math.sign(score.value) * 2_000 : score.value;
  const whiteShare = 50 + 50 * Math.tanh(centipawns / 400);
  return 100 - Math.max(3, Math.min(97, whiteShare));
}
