import { ChessRules } from "@chess-agent/chess-domain";
import type { ReviewPositionEvent as Position } from "@chess-agent/event-protocol";
import type { GameView } from "./index.js";

export const grades = {
  brilliant: ["妙手", "Brilliant", "!!", "#008981"],
  great: ["精彩", "Great", "!", "#2474c2"],
  best: ["最佳", "Best", "★", "#408335"],
  excellent: ["优秀", "Excellent", "✓", "#548747"],
  good: ["好棋", "Good", "•", "#657d64"],
  book: ["定式", "Book", "书", "#97734c"],
  inaccuracy: ["不精确", "Inaccuracy", "?!", "#b47d00"],
  mistake: ["失误", "Mistake", "?", "#dc641a"],
  miss: ["错失杀棋", "Miss", "×", "#b7456a"],
  blunder: ["严重失误", "Blunder", "??", "#ca3d42"],
  unknown: ["缺少评分", "Unrated", "–", "#737c92"]
} as const;
export type Grade = keyof typeof grades;
type Move = GameView["moves"][number];

export function bookLength(moves: readonly Move[], lines: readonly { moves: string }[]) {
  let longest = 0;
  for (const line of lines) {
    const sequence = line.moves.split(" ");
    let i = 0;
    while (i < sequence.length && sequence[i] === moves[i]?.san) i++;
    longest = Math.max(longest, i);
  }
  return longest;
}

// Relative to the side to move. Mate zero means that side has been checkmated.
export function engineValue({ score: { type, value } }: Pick<Position, "score">) {
  if (type === "centipawn") return value;
  return value > 0 ? 100000 - value : -100000 - value;
}

const values: Record<string, number> = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 };

function pieceValue(fen: string, square: string) {
  const rank = fen.split(" ")[0]?.split("/")[8 - Number(square[1])];
  const piece = rank?.replace(/[1-8]/g, n => ".".repeat(Number(n)))[square.charCodeAt(0) - 97];
  return values[piece?.toUpperCase() ?? ""] ?? 0;
}

// Require a legal way to accept the offer, even after an immediate recapture.
// A pinned defender, a routine trade or a forced reply is not a sacrifice.
function sacrifice(before: Position, after: Position, move: Move) {
  const target = move.uci.slice(2, 4);
  const cost = pieceValue(after.fen, target) - pieceValue(before.fen, target);
  if (cost < 2 || !/^[NBRQ]/.test(move.san)) return;
  for (const reply of new ChessRules(after.fen).legalMoves()) {
    if (reply.to !== target) continue;
    const accepted = new ChessRules(after.fen).makeMove(reply.uci);
    const recapture = new ChessRules(accepted.fenAfter).legalMoves().some(m => m.to === target);
    if (recapture && cost - pieceValue(accepted.fenAfter, target) < 2) continue;
    if (new ChessRules(before.fen).legalMoves().length < 2) return;
    return reply.san;
  }
}

export interface Annotation {
  grade: Grade;
  reason: string;
}

function classify(move: Move, before: Position | undefined, after: Position | undefined,
  previous: Position | undefined, previousMove: Move | undefined): Annotation {
  if (!before || !after || before.perspective === after.perspective) {
    return { grade: "unknown", reason: "缺少相邻局面评分，可重新运行 Stockfish。" };
  }
  const best = before.bestMove === move.uci;
  const start = engineValue(before);
  const end = -engineValue(after);
  const loss = best ? 0 : Math.max(0, start - end);
  if (after.score.type === "mate" && after.score.value === 0) {
    return { grade: "best", reason: "这一步直接将死对手。" };
  }
  if (!best && before.score.type === "mate" && start > 0 && (after.score.type !== "mate" || end < 0)) {
    return { grade: "miss", reason: "走子前有强制将杀，实战后引擎未再找到这条机会。" };
  }
  if (loss >= 50) {
    const reason = after.score.type === "mate" && end < 0
      ? "对手现在有强制将杀。" : "走子方的评估下降了 " + (loss / 100).toFixed(2) + " 兵。";
    return { grade: loss >= 200 ? "blunder" : loss >= 100 ? "mistake" : "inaccuracy", reason };
  }
  if (best && end >= -40 && (start < 300 || before.score.type === "mate")) {
    const reply = sacrifice(before, after, move);
    if (reply) return { grade: "brilliant", reason: "引擎首选的弃子妙手。对方可以走 " + reply + " 接受弃子。" };
  }
  if (best && previous && previous.bestMove !== previousMove?.uci && engineValue(previous) >= -50
    && start >= 100 && end >= 100 && new ChessRules(before.fen).legalMoves().length > 1) {
    return { grade: "great", reason: "抓住对手上一手的失误，走出引擎首选并取得明显优势。" };
  }
  if (best) return { grade: "best", reason: "与 Stockfish 的首选着法一致。" };
  if (loss <= 20) return { grade: "excellent", reason: "与引擎首选的评估非常接近。" };
  return { grade: "good", reason: "可行的着法，还有小幅改进空间。" };
}

export function annotateMoves(moves: readonly Move[], positions: readonly Position[]) {
  const byPly = new Map(positions.map(p => [p.ply, p]));
  return moves.map((move, i) => classify(move, byPly.get(i), byPly.get(i + 1), byPly.get(i - 1), moves[i - 1]));
}

export function applyBook(annotations: readonly Annotation[], moves: readonly Move[], lines: readonly { moves: string }[]): readonly Annotation[] {
  const plies = bookLength(moves, lines);
  return annotations.map((item, i) => i < plies && !moves[i]?.san.endsWith("#") && ["best", "excellent", "good"].includes(item.grade)
    ? { grade: "book", reason: "实战顺序符合开局库中的路线。" } : item);
}
