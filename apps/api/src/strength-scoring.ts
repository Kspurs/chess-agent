import { ChessRules, STANDARD_START_FEN, type ChessMove, type Fen } from "@chess-agent/chess-domain";
import type { AnalysisRequest, EngineAnalysis, EngineScore } from "@chess-agent/engine";
import type { StrengthDimension, StrengthProvider, StrengthReport, StrengthSkill } from "@chess-agent/shared-types";
import type { StrengthGame } from "./strength-history.js";

export type StrengthAnalyzer = (request: AnalysisRequest) => Promise<EngineAnalysis>;
type Phase = "opening" | "middlegame" | "endgame";
type Sample = { phase: Phase; move: ChessMove; fen: Fen; inCheck: boolean };
const depth = 10;
const minimumSamples = 3;
const skills: ReadonlyArray<Pick<StrengthDimension, "key" | "label" | "description" | "advice">> = [
  { key: "opening", label: "开局", description: "前 10 回合的走子质量。", advice: "复盘开局阶段损失最大的着法，比较实战和推荐走法对出子、王安全的影响。" },
  { key: "middlegame", label: "中局", description: "第 10 回合后、双方仍有较多子力时的决策质量。", advice: "在关键局面列出两种计划，分别算出对手最强的回应，再决定换子还是进攻。" },
  { key: "endgame", label: "残局", description: "双方除王和兵外的子力合计不超过 14 分时的走子质量。", advice: "从换子后的局面重下，比较激活王和推进通路兵的先后次序。" },
  { key: "tactics", label: "战术", description: "最佳着法能将军、升变或明显优于次选时，把握机会的能力。", advice: "落子前依次检查将军、吃子和直接威胁，算完对方的反击再走。" },
  { key: "defense", label: "防守", description: "被将军或处于可抵抗的劣势时，减少局面损失的能力。", advice: "先找出对方下一手的威胁，再比较防守、兑子和带先手的反击。" },
  { key: "conversion", label: "优势转化", description: "明显占优时的走子质量与这些对局的最终得分各占一半。", advice: "有优势时先排除对手的反击，重点复盘曾经领先却未能取胜的对局。" }
];

export function gamePhase(fen: Fen, ply: number): Phase {
  let material = 0;
  for (const piece of fen.split(" ")[0]!.toLowerCase()) {
    if (piece === "q") material += 9;
    else if (piece === "r") material += 5;
    else if (piece === "b" || piece === "n") material += 3;
  }
  return material <= 14 ? "endgame" : ply <= 20 ? "opening" : "middlegame";
}

// Sample evenly within each phase, independent of the player's choice and the final result.
// The budgets prevent very long games or a long opening repertoire from dominating the report.
function samples(game: StrengthGame): Sample[] {
  const groups: Record<Phase, Sample[]> = { opening: [], middlegame: [], endgame: [] };
  for (let i = game.color === "white" ? 0 : 1; i < game.moves.length; i += 2) {
    const move = game.moves[i]!;
    const previous = game.moves[i - 1];
    const fen = previous?.fenAfter ?? STANDARD_START_FEN;
    const phase = gamePhase(fen, move.ply);
    groups[phase].push({ phase, move, fen, inCheck: previous?.san.endsWith("+") ?? false });
  }
  // Vary the offsets across games so, for example, the same two move numbers
  // do not represent every ten-move opening. Repeating a report preserves the picks.
  let offset = 0;
  for (const char of game.id) offset = (offset * 31 + char.charCodeAt(0)) >>> 0;
  const pick = (group: Sample[], budget: number) => {
    const count = Math.min(group.length, budget);
    return Array.from({ length: count }, (_, i) => {
      const start = Math.floor(i * group.length / count);
      const end = Math.floor((i + 1) * group.length / count);
      const selected = group[start + offset % (end - start)]!;
      offset = Math.floor(offset / (end - start));
      return selected;
    });
  };
  return [...pick(groups.opening, 2), ...pick(groups.middlegame, 4), ...pick(groups.endgame, 3)];
}

// A bounded utility, not a calibrated win probability. A pawn near equality matters
// more than an extra pawn when already winning. Mate 0 means the side to move is mated.
export function utility(score: EngineScore): number {
  if (score.type === "mate") return score.value > 0 ? 1 : 0;
  return 1 / (1 + Math.exp(-score.value / 200));
}

export function decisionScore(loss: number) {
  return 100 * Math.exp(-7 * Math.max(0, loss - 0.015));
}

interface Stats {
  mistakeGames: Set<string>;
  total: number;
  count: number;
  bestMoves: number;
  mistakes: number;
  worstLoss: number;
  example?: StrengthDimension["example"];
}

export async function scoreStrength(
  provider: StrengthProvider, username: string, games: readonly StrengthGame[], analyze: StrengthAnalyzer,
  signal: AbortSignal, onProgress: (processed: number) => void
): Promise<StrengthReport> {
  const stats = new Map<StrengthSkill, Stats>(skills.map(({ key }) => [key, {
    mistakeGames: new Set<string>(), total: 0, count: 0, bestMoves: 0, mistakes: 0, worstLoss: 0.05
  }]));
  const leading = new Set<StrengthGame>();
  const cache = new Map<string, EngineAnalysis>();
  async function evaluate(fen: Fen, multiPv: number) {
    signal.throwIfAborted();
    const key = multiPv + ":" + fen;
    const previous = cache.get(key);
    if (previous) return previous;
    const analysis = await analyze({ fen, depth, multiPv });
    if (!analysis.variations[0]) throw new Error("Missing principal variation");
    cache.set(key, analysis);
    return analysis;
  }

  let positions = 0;
  for (const [index, game] of games.entries()) {
    for (const { phase, move, fen, inCheck } of samples(game)) {
      const before = await evaluate(fen, 2);
      const [best, second] = before.variations;
      const bestUci = best?.moves[0];
      // A forced reply is not a decision. A lost position also offers little discrimination.
      if (!best || !second || !bestUci || utility(best.score) < 0.1) continue;
      const baseline = utility(best.score);
      const played = before.variations.find((line) => line.moves[0] === move.uci);
      // The next position is evaluated for the opponent, including when the player was Black.
      const actual = played ? utility(played.score) : 1 - utility((await evaluate(move.fenAfter, 1)).variations[0]!.score);
      const loss = Math.max(0, baseline - actual);
      const score = decisionScore(loss);
      const bestSan = new ChessRules(fen).makeMove(bestUci).san;
      const keys: StrengthSkill[] = [phase];
      if (/[+#=]/u.test(bestSan) || baseline - utility(second.score) >= 0.1) keys.push("tactics");
      if (inCheck || baseline <= 0.425) keys.push("defense");
      if (baseline >= 0.68) {
        keys.push("conversion");
        leading.add(game);
      }
      positions++;
      for (const key of keys) {
        const bucket = stats.get(key)!;
        bucket.total += score;
        bucket.count++;
        if (bestUci === move.uci) bucket.bestMoves++;
        if (loss >= 0.1) { bucket.mistakes++; bucket.mistakeGames.add(game.id); }
        if (loss > bucket.worstLoss) {
          bucket.worstLoss = loss;
          bucket.example = {
            url: game.url, opponent: game.opponent, color: game.color, moveNumber: Math.ceil(move.ply / 2),
            played: move.san, best: bestSan, fenBefore: fen, bestUci
          };
        }
      }
    }
    onProgress(index + 1);
  }

  const dimensions: StrengthDimension[] = skills.map((skill) => {
    const { total, count, bestMoves, mistakes, mistakeGames, example } = stats.get(skill.key)!;
    let score = count >= minimumSamples ? Math.round(total / count) : null;
    let description = skill.description;
    if (skill.key === "conversion") {
      const wins = [...leading].filter((game) => game.result === "win").length;
      const draws = [...leading].filter((game) => game.result === "draw").length;
      if (leading.size) description += `抽样中有 ${leading.size} 局曾占优，最终 ${wins} 胜 ${draws} 和。`;
      score = leading.size < minimumSamples ? null : Math.round((total / count + (wins + draws / 2) * 100 / leading.size) / 2);
    } else if (count) {
      description += `${count} 个局面中，${bestMoves} 次走出引擎首选，${mistakes} 次出现明显损失。`;
    }
    const advice = score !== null ? skill.advice : skill.key === "conversion"
      ? "至少需要 3 局曾明显占优的对局才能评分。" : "至少需要 3 个符合条件的局面才能评分。";
    return { ...skill, description, advice, score, samples: count, mistakeGames: mistakeGames.size, ...(example ? { example } : {}) };
  });
  const rated = dimensions.flatMap(({ score }) => score === null ? [] : [score]);
  const wins = games.filter((game) => game.result === "win").length;
  const draws = games.filter((game) => game.result === "draw").length;
  return {
    username, provider, generatedAt: new Date().toISOString(), firstGameAt: games.at(-1)!.playedAt, lastGameAt: games[0]!.playedAt,
    games: games.length, wins, draws, losses: games.length - wins - draws, positions, depth, dimensions,
    overall: rated.length < 3 ? null : Math.round(rated.reduce((sum, score) => sum + score, 0) / rated.length)
  };
}
