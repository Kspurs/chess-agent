import { ChessRules, type Fen, type UciMove } from "@chess-agent/chess-domain";
import type { EngineScore } from "@chess-agent/engine";
import type { ReviewArtifact } from "@chess-agent/review";
import type { DeepReview, StrengthReport } from "@chess-agent/shared-types";
import { decisionScore, gamePhase, utility } from "./strength-scoring.js";

type Game = NonNullable<ReviewArtifact["gameSummary"]>;
const names = { opening: "开局", middlegame: "中局", endgame: "残局" };
const labels = { inaccuracy: "不精确", mistake: "失误", blunder: "严重失误" };

function line(fen: Fen, moves: readonly UciMove[]) {
  const rules = new ChessRules(fen);
  return moves.slice(0, 5).map(move => rules.makeMove(move).san).join(" ");
}

function moveEvidence(fen: Fen, move: UciMove) {
  const rules = new ChessRules(fen);
  const { san } = rules.makeMove(move);
  return { san, attacks: rules.attackedSquares(move.slice(2, 4)) };
}

// Both evaluations in a pair are relative to the player who made the move.
function evaluation(score: EngineScore, flip: boolean) {
  const value = flip ? -score.value : score.value;
  if (score.type === "centipawn") return (value > 0 ? "+" : "") + (value / 100).toFixed(2);
  if (value === 0) return flip ? "已将死对手" : "已被将死";
  return value > 0 ? value + " 步杀" : "被 " + Math.abs(value) + " 步杀";
}

function trends(profile?: StrengthReport) {
  if (!profile) return { history: "近期对局暂不可用，本次建议仅依据本局。" };
  const source = profile.provider === "lichess" ? "Lichess" : "Chess.com";
  const prefix = source + " 最近 " + profile.games + " 局抽样";
  const rated = profile.dimensions.filter(d => d.score !== null).sort((a, b) => a.score! - b.score!);
  const focus = rated.find(d => (d.mistakeGames ?? 0) >= 2) ?? rated[0];
  if (!focus) return { history: prefix + "的有效样本不足，本次建议仅依据本局。" };
  const repeated = (focus.mistakeGames ?? 0) >= 2
    ? "，其中 " + focus.mistakeGames + " 局在这项出现明显损失" : "";
  return { history: prefix + "中，" + focus.label + "得分 " + focus.score + "/100" + repeated + "。", focus };
}

export function buildReport(review: ReviewArtifact, game: Game, profile?: StrengthReport) {
  const positions = new Map(review.positions.map(p => [p.ply, p]));
  const side = game.color === "white" ? "白方" : "黑方";
  const result = ({ "1-0": "白胜", "0-1": "黑胜", "1/2-1/2": "和棋", "*": "结果未知" })[game.result];
  const scores = { opening: [] as number[], middlegame: [] as number[], endgame: [] as number[] };
  for (const before of review.positions) {
    const after = positions.get(before.ply + 1);
    if (!after || before.perspective !== game.color) continue;
    const best = before.bestMove && new ChessRules(before.fen).makeMove(before.bestMove).san;
    const loss = best && best === game.moves[before.ply] ? 0 : utility(before.score) - (1 - utility(after.score));
    scores[gamePhase(before.fen, before.ply + 1)].push(decisionScore(loss));
  }
  const phases = (Object.keys(scores) as (keyof typeof names)[]).map(key => {
    const values = scores[key];
    const count = values.length;
    return { label: names[key], count, accuracy: count ? Math.round(values.reduce((a, b) => a + b, 0) / count) : null };
  });
  const evidence = review.criticalMoments.flatMap(moment => {
    const { ply, fenBefore, playedMove, bestMove, bestLine, classification } = moment;
    const before = positions.get(ply - 1);
    const after = positions.get(ply);
    if (!before || !after || bestMove === playedMove) return [];
    const played = moveEvidence(fenBefore, playedMove);
    const preferred = bestMove && moveEvidence(fenBefore, bestMove);
    const best = preferred?.san ?? "暂无";
    const reply = line(after.fen, after.bestLine);
    const move = Math.ceil(ply / 2) + (ply % 2 ? ". " : "... ") + played.san;
    return [{
      ply, move, mine: before.perspective === game.color, label: labels[classification], best,
      before: evaluation(before.score, false), after: evaluation(after.score, true),
      line: line(fenBefore, bestLine), fenBefore, reply, attacks: { played: played.attacks, best: preferred?.attacks }
    }];
  });
  const { history, focus } = trends(profile);
  const moments = evidence.map(({ fenBefore: _fen, attacks: _attacks, reply, ...item }) => ({
    ...item, explanation: reply.endsWith("#") ? "实战后，对方有强制将杀变化 " + reply + "。请对照首选着法检查杀棋威胁。"
      : reply ? "实战后，对方可走 " + reply + "。请与推荐变化对照。" : "对照实战和引擎推荐，检查对手的应手。"
  }));
  const loss = new Map(review.criticalMoments.map(m => [m.ply, m.lossCentipawns]));
  const critical = [...moments].sort((a, b) => loss.get(b.ply)! - loss.get(a.ply)!);
  const target = critical.find(m => m.mine) ?? critical[0];
  const report: DeepReview = {
    side, result, history, phases, moments, ai: false,
    summary: critical.length ? "本局最值得回看的转折是 " + critical[0]!.move + "，被引擎标为" + critical[0]!.label + "。"
      : "引擎未标记明显失误，可逐步对照实战与推荐着法。",
    training: (focus?.advice ?? "") + (target ? "回到 " + target.move + " 之前，先找两个候选着法，再对照引擎变化。"
      : "挑一个用时较长的局面，写下两个候选着法和对方最强应手，再核对引擎。")
  };
  return {
    report,
    evidence: JSON.stringify({
      side, result, phases, moves: game.moves,
      // Show exact counts directly in the UI. They count games, not repeated tactical motifs.
      trainingFocus: focus && { dimension: focus.label, advice: focus.advice },
      moments: evidence, depth: review.engineDepth
    })
  };
}

export const reportPrompt = `请用简明中文为这盘已结束的棋写教练报告。只返回 JSON 对象，不加 Markdown。
格式 {"summary":"…","notes":[{"ply":1,"best":"原样复制当前条目的 best","text":"…"}],"training":"…"}。
summary 用两三句话概括我的表现、实际胜负和转折。分清我方和对手，不推断未提供的时间或认输原因。
notes 对证据 moments 中每个 ply 各写一条，逐条解释实战忽略了什么、对手能怎样利用、首选为什么更好。每条不超过 90 字，无关键着则为空数组。
每条只能分析该条的走子方，mine=false 时分析对手本手的得失，切勿评价我方下一手。只引用该条的 move、best、line 和 reply，不得将其他回合的建议搬到本条。着法和评分已有单独展示，重点讲清威胁和计划。
attacks.played 和 attacks.best 分别是实战和首选落子后该棋子直接控制的全部格子。仅用这些信息理解局面，讲解中不要断言某格由谁保护、控制或无人防守。不要声称首选是唯一着，不要猜测棋手水平、心理或棋翼名称。
training 结合本局和 trainingFocus 给出可执行的练习。trainingFocus 仅表示近期需要训练的维度，没有它就只参考本局。历史统计已单独展示，切勿推断其他对局有相同战术或失误，不要编造评分、着法或训练记录。
证据中 moves、move、best、line、reply 均用 SAN，line 是首选变化，reply 是实战落子后的引擎应手，变化不等于实战。before 和 after 均为走子方视角。`;

// The model sometimes infers defenders from another variation. Omit specific
// claims about square coverage and fall back to the verified PV if needed.
function withoutCoverageClaims(text: string) {
  return text.split(/(?<=[。！？\n])/u).filter(sentence => {
    if (/无人防守|无子保护|无人保护|毫无保护|没有防守|无根子/u.test(sentence)) return false;
    return !(/[a-h][1-8]/iu.test(sentence) && /保护|保卫|守护|控制|防守着|看守|防护/u.test(sentence));
  }).join("").trim();
}

export function addCommentary(report: DeepReview, message: string): DeepReview {
  const parsed = JSON.parse(message.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\x60{3}$/, ""));
  const valid = (text: unknown): text is string =>
    typeof text === "string" && text.length <= 800 && /[\u4e00-\u9fff]/u.test(text);
  if (!valid(parsed?.summary) || !valid(parsed.training) || !Array.isArray(parsed.notes)
    || parsed.notes.length !== report.moments.length) throw new Error("Incomplete report");
  const notes = new Map<number, string>();
  for (const note of parsed.notes) {
    if (!valid(note?.text) || !report.moments.some(m => m.ply === note.ply && m.best === note.best)) throw new Error("Invalid commentary");
    notes.set(note.ply, note.text.trim());
  }
  const moments = report.moments.map(moment => {
    const explanation = notes.get(moment.ply);
    if (!explanation) throw new Error("Missing commentary");
    return { ...moment, explanation: withoutCoverageClaims(explanation) || moment.explanation };
  });
  const summary = withoutCoverageClaims(parsed.summary);
  const training = withoutCoverageClaims(parsed.training);
  return { ...report, ai: !!(summary || training || moments.some((m, i) => m.explanation !== report.moments[i]?.explanation)),
    summary: summary || report.summary, training: training || report.training, moments };
}
