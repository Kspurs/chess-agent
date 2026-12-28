import { ChessRules } from "@chess-agent/chess-domain";
import type { ReviewPositionEvent as Position } from "@chess-agent/event-protocol";
import { analyzePosition, fenToBoard, type GameView } from "./index.js";
import { engineValue, type Annotation } from "./move-grades.js";

export interface Challenge {
  ply: number;
  before: Position;
  actual: Position;
  played: GameView["moves"][number];
  best: string;
}

export function retryMoves(moves: GameView["moves"], positions: readonly Position[], marks: readonly Annotation[]) {
  const byPly = new Map(positions.map(p => [p.ply, p]));
  const result: Challenge[] = [];
  marks.forEach(({ grade }, i) => {
    if (!["inaccuracy", "mistake", "miss", "blunder"].includes(grade)) return;
    const before = byPly.get(i);
    const actual = byPly.get(i + 1);
    const played = moves[i];
    if (!before?.bestMove || !actual || !played || before.bestMove === played.uci) return;
    if (before.perspective === actual.perspective || before.perspective !== (i % 2 ? "black" : "white")) return;
    const legal = new ChessRules(before.fen).legalMoves();
    if (!legal.some(m => m.uci === before.bestMove) || !legal.some(m => m.uci === played.uci)) return;
    result.push({ ply: i + 1, before, actual, played, best: before.bestMove });
  });
  return result;
}

// Validate each move against its own branch. A truncated PV can still be replayed.
export function replay(fen: string, moves: readonly string[]) {
  const rules = new ChessRules(fen);
  const line = [];
  for (const move of moves.slice(0, 8)) {
    try { line.push(rules.makeMove(move)); }
    catch { break; }
  }
  return line;
}

function pieceAt(fen: string, square: string) {
  const piece = fenToBoard(fen)[8 - Number(square[1])]?.[square.charCodeAt(0) - 97];
  const names: Record<string, string> = { p: "兵", n: "马", b: "象", r: "车", q: "后", k: "王" };
  return names[piece?.toLowerCase() ?? ""];
}

export function bestLesson({ before, actual, best, played }: Challenge) {
  const line = replay(before.fen, before.bestLine[0] === best ? before.bestLine : [best]);
  const first = line[0]!;
  const rules = new ChessRules(first.fenAfter);
  const target = best.slice(2, 4);
  const piece = pieceAt(first.fenAfter, target);
  const reply = replay(actual.fen, actual.bestLine.slice(0, 1))[0];
  const points: string[] = [];
  if (first.san.endsWith("#")) points.push("这一步直接将死对手。");
  else {
    if (first.san.startsWith("O-O")) points.push("通过易位，同时调整王和车的位置。");
    else if (first.san.includes("x")) points.push("吃掉 " + target + " 的" + (pieceAt(before.fen, target) ?? "兵") + "。");
    if (first.san.endsWith("+")) points.push("这步将军迫使对手先应将。");
    const attacks = rules.attackedSquares(target);
    const board = fenToBoard(first.fenAfter);
    const threat = attacks.find(square => {
      const p = board[8 - Number(square[1])]?.[square.charCodeAt(0) - 97];
      return !!p && (before.perspective === "white" ? /[qrnb]/ : /[QRNB]/).test(p);
    });
    if (threat) points.push(target + " 的" + piece + "瞄准了 " + threat + " 的对方" + pieceAt(first.fenAfter, threat) + "。");
    if (reply?.san.endsWith("#") && !rules.legalMoves().some(m => m.san.endsWith("#"))) {
      points.push("实战 " + played.san + " 让对手可以 " + reply.san + "，而 " + first.san + " 避开了一步杀。");
    } else if (before.score.type === "mate" && before.score.value > 0) {
      points.push("引擎找到了 " + before.score.value + " 步将杀，重点看对方应手后的连续威胁。");
    } else if (reply) {
      points.push("实战 " + played.san + " 后，对手可以走 " + reply.san + "。");
    }
    if (line[1] && line[2]) points.push("改走 " + first.san + " 后，若对手应 " + line[1].san + "，可接 " + line[2].san + "。");
  }
  return { line, text: points.join("") || "对比实战和首选的局面评分，检查对方的应手。" };
}

export function scoreText(value: number) {
  if (Math.abs(value) === 100000) return value > 0 ? "将死对手" : "被将死";
  if (Math.abs(value) >= 99000) return (value < 0 ? "被 " : "") + (100000 - Math.abs(value)) + " 步杀";
  return (value > 0 ? "+" : "") + (value / 100).toFixed(2);
}

export async function assessMove(challenge: Challenge, uci: string, signal: AbortSignal) {
  const { before, actual, played, best } = challenge;
  const rules = new ChessRules(before.fen);
  const move = rules.makeMove(uci);
  const original = -engineValue(actual);
  const preferred = engineValue(before);
  if (uci === best) return { title: "找到最佳着法", value: preferred, detail: "与 Stockfish 的首选一致。" };
  if (uci === played.uci) {
    const reply = actual.bestMove && replay(actual.fen, [actual.bestMove])[0];
    return { title: "和实战相同", value: original,
      detail: reply ? "再想一想，怎样应对 " + reply.san + "？" : "再找一个候选着法，先检查对方的威胁。" };
  }
  const state = rules.state();
  if (state.checkmate) return { title: "直接将死", value: 100000, detail: "你找到了另一种将杀方式。" };
  const analysis = state.gameOver ? undefined : await analyzePosition(move.fenAfter, signal);
  if (analysis && (analysis.fen !== move.fenAfter || analysis.perspective !== state.turn || !Number.isFinite(analysis.score?.value))) {
    throw new Error("局面不匹配");
  }
  const value = analysis ? -engineValue(analysis) : 0;
  const reply = analysis?.bestMove && replay(move.fenAfter, [analysis.bestMove])[0];
  const detail = !analysis ? "这步棋达成和棋。" : reply ? "对手的最佳应手是 " + reply.san + "。" : "";
  const title = value >= 99000 ? "找到强制将杀"
    : value <= -99000 ? "对手有强制将杀"
    : preferred - value <= 20 ? "接近最佳"
    : value > original + 10 ? "比实战更好"
    : value < original - 10 ? "不如实战" : "与实战接近";
  return { title, value, detail };
}
