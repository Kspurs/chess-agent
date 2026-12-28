import { useContext, useId, useMemo, useState, type CSSProperties } from "react";
import { GradeBadge } from "./MoveGrades.js";
import type { Grade } from "./move-grades.js";
import { Chessboard } from "react-chessboard";
import { ChessRules } from "@chess-agent/chess-domain";
import { AppearanceContext, palettes, pieceSets } from "./Appearance.js";

export const START_FEN = new ChessRules().state().fen;
const notation = { fontSize: "clamp(9px, 2.25cqi, 15px)", fontWeight: 700, lineHeight: 1.1 };

interface BoardProps {
  readonly fen: string;
  readonly orientation?: "white" | "black";
  readonly grade?: Grade | undefined;
  readonly lastMove?: string | undefined;
  readonly bestMove?: string | undefined;
  readonly onMove?: ((uci: string) => void) | undefined;
}

export function Board({ fen, orientation = "white", lastMove, bestMove, grade, onMove }: BoardProps) {
  const id = useId();
  const { palette, shape } = useContext(AppearanceContext);
  const [, light, dark] = palettes[palette];
  const [selection, setSelection] = useState<{ fen: string; square: string }>();
  const [promotion, setPromotion] = useState<{ fen: string; moves: ReturnType<ChessRules["legalMoves"]> }>();
  const choosing = promotion?.fen === fen && onMove !== undefined;
  const interactive = !!onMove && !choosing;
  const selected = interactive && selection?.fen === fen ? selection.square : undefined;
  const legalMoves = useMemo(() => new ChessRules(fen).legalMoves(), [fen]);
  const squareStyles: Record<string, CSSProperties> = {};
  if (lastMove !== undefined) {
    for (const square of [lastMove.slice(0, 2), lastMove.slice(2, 4)]) squareStyles[square] = { backgroundColor: "#ffff0080" };
  }
  if (selected !== undefined) {
    squareStyles[selected] = { backgroundColor: "#fff50098", boxShadow: "inset 0 0 0 3px #8b78064d" };
    for (const move of legalMoves) {
      if (move.from !== selected) continue;
      squareStyles[move.to] = { ...squareStyles[move.to], backgroundImage: move.san.includes("x")
        ? "radial-gradient(circle, transparent 56%, #17200740 57%)"
        : "radial-gradient(circle, #17200740 21%, transparent 22%)" };
    }
  }

  function play(from: string, to: string): boolean {
    if (!interactive || !onMove) return false;
    const candidates = legalMoves.filter((move) => move.from === from && move.to === to);
    const move = candidates[0];
    if (move === undefined) return false;
    setSelection(undefined);
    if (candidates.length > 1) setPromotion({ fen, moves: candidates });
    else onMove(move.uci);
    return true;
  }

  const file = lastMove ? lastMove.charCodeAt(2) - 97 : 0;
  const rank = Number(lastMove?.[3]);
  const white = orientation === "white";
  return <div className="board-frame" role="group" aria-label="国际象棋棋盘">
      <Chessboard options={{
        id,
        position: fen,
        pieces: pieceSets[shape],
        boardOrientation: orientation,
        showNotation: true,
        animationDurationInMs: 180,
        boardStyle: { gridTemplateColumns: "repeat(8,minmax(0,1fr))", gridTemplateRows: "repeat(8,minmax(0,1fr))" },
        lightSquareStyle: { backgroundColor: light },
        darkSquareStyle: { backgroundColor: dark },
        lightSquareNotationStyle: { color: dark },
        darkSquareNotationStyle: { color: light },
        alphaNotationStyle: { ...notation, bottom: 2, right: 3 },
        numericNotationStyle: { ...notation, left: 3, top: 2 },
        dropSquareStyle: { boxShadow: "inset 0 0 0 4px #ffffffa6" },
        squareStyles,
        arrows: bestMove === undefined ? [] : [{ startSquare: bestMove.slice(0, 2), endSquare: bestMove.slice(2, 4), color: "#f29d19" }],
        allowDragging: interactive,
        canDragPiece: ({ square }) => legalMoves.some((move) => move.from === square),
        onPieceDrag: ({ square }) => { if (square) setSelection({ fen, square }); },
        onPieceDragCancel: () => setSelection(undefined),
        onPieceDrop: ({ sourceSquare, targetSquare }) => targetSquare !== null && play(sourceSquare, targetSquare),
        onSquareClick: ({ square }) => {
          if (!interactive) return;
          if (selected !== undefined && play(selected, square)) return;
          setSelection(selected !== square && legalMoves.some(({ from }) => from === square) ? { fen, square } : undefined);
        }
      }} />
    {grade && lastMove && <div className="board-grade" style={{
      left: ((white ? file : 7 - file) + 0.75) * 12.5 + "%",
      top: ((white ? 8 - rank : rank - 1) + 0.25) * 12.5 + "%"
    }}><GradeBadge grade={grade} /></div>}
    {choosing && <div className="promotion-picker" role="dialog" aria-label="升变选择">
      <span>选择升变</span>
      {promotion.moves.map((move) => <button key={move.uci} onClick={() => {
        setPromotion(undefined);
        onMove(move.uci);
      }}>{move.promotion && ({ q: "后", r: "车", b: "象", n: "马" })[move.promotion]}</button>)}
      <button onClick={() => setPromotion(undefined)}>取消</button>
    </div>}
  </div>;
}
