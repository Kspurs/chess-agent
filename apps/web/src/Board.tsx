import { useId, useMemo, useState } from "react";
import { Chessboard } from "react-chessboard";
import { ChessRules } from "@chess-agent/chess-domain";

export const START_FEN = new ChessRules().state().fen;

interface BoardProps {
  readonly fen: string;
  readonly orientation?: "white" | "black";
  readonly lastMove?: string | undefined;
  readonly bestMove?: string | undefined;
  readonly onMove?: ((uci: string) => void) | undefined;
}

export function Board({ fen, orientation = "white", lastMove, bestMove, onMove }: BoardProps) {
  const id = useId();
  const [selection, setSelection] = useState<{ fen: string; square: string }>();
  const [promotion, setPromotion] = useState<{ fen: string; moves: ReturnType<ChessRules["legalMoves"]> }>();
  const selected = onMove !== undefined && selection?.fen === fen ? selection.square : undefined;
  const legalMoves = useMemo(() => new ChessRules(fen).legalMoves(), [fen]);
  const targets = new Set(legalMoves.filter(({ from }) => from === selected).map(({ to }) => to));
  const squareStyles: Record<string, { backgroundColor: string } | { backgroundImage: string }> = {};
  if (lastMove !== undefined) {
    for (const square of [lastMove.slice(0, 2), lastMove.slice(2, 4)]) squareStyles[square] = { backgroundColor: "#b7d26c88" };
  }
  if (selected !== undefined) squareStyles[selected] = { backgroundColor: "#b7d26c" };
  for (const target of targets) squareStyles[target] = { backgroundImage: "radial-gradient(circle, #20241d66 20%, transparent 22%)" };

  function play(from: string, to: string): boolean {
    if (onMove === undefined) return false;
    const candidates = legalMoves.filter((move) => move.from === from && move.to === to);
    const move = candidates[0];
    if (move === undefined) return false;
    setSelection(undefined);
    if (candidates.length > 1) setPromotion({ fen, moves: candidates });
    else onMove(move.uci);
    return true;
  }

  return <>
    <div className="board-frame" aria-label="Chess board">
      <Chessboard options={{
        id,
        position: fen,
        boardOrientation: orientation,
        showNotation: true,
        animationDurationInMs: 180,
        boardStyle: { width: "100%", aspectRatio: "1 / 1" },
        lightSquareStyle: { backgroundColor: "#d8d2b2" },
        darkSquareStyle: { backgroundColor: "#6f8055" },
        squareStyles,
        arrows: bestMove === undefined ? [] : [{ startSquare: bestMove.slice(0, 2), endSquare: bestMove.slice(2, 4), color: "#9fca45" }],
        allowDragging: onMove !== undefined,
        onPieceDrop: ({ sourceSquare, targetSquare }) => targetSquare !== null && play(sourceSquare, targetSquare),
        onSquareClick: ({ square }) => {
          if (onMove === undefined) return;
          if (selected !== undefined && play(selected, square)) return;
          setSelection(selected !== square && legalMoves.some(({ from }) => from === square) ? { fen, square } : undefined);
        }
      }} />
    </div>
    {promotion?.fen === fen && onMove !== undefined && <div className="promotion-picker" role="dialog" aria-label="Choose promotion piece">
      <span>Promote to</span>
      {promotion.moves.map((move) => <button key={move.uci} onClick={() => {
        setPromotion(undefined);
        onMove(move.uci);
      }}>{move.promotion?.toUpperCase()}</button>)}
      <button onClick={() => setPromotion(undefined)}>Cancel</button>
    </div>}
  </>;
}
