import { ChessRules } from "@chess-agent/chess-domain";

const lessons = [
  {
    id: "italian-game", eco: "C50", name: "Italian Game", nameZh: "意大利开局",
    summary: "Develop quickly and use the bishop on c4 to put pressure on f7.",
    summaryZh: "快速出子，让 c4 的象瞄准 f7，并准备王车易位。",
    line: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"]
  },
  {
    id: "queens-gambit", eco: "D30", name: "Queen’s Gambit Declined", nameZh: "后翼弃兵拒绝变例",
    summary: "White challenges d5 with the c-pawn. Black holds the center with e6.",
    summaryZh: "白方用 c 兵挑战 d5，黑方用 e6 支撑中心兵。",
    line: ["d4", "d5", "c4", "e6", "Nc3", "Nf6"]
  },
  {
    id: "sicilian-defense", eco: "B50", name: "Sicilian Defense", nameZh: "西西里防御",
    summary: "Black contests d4 from the flank with c5, creating an asymmetric pawn structure.",
    summaryZh: "黑方用 c5 从侧翼争夺 d4，形成不对称的兵型。",
    line: ["e4", "c5", "Nf3", "d6"]
  },
  {
    id: "caro-kann", eco: "B12", name: "Caro–Kann Defense", nameZh: "卡罗康防御",
    summary: "Black prepares d5 with c6. In the Advance Variation, the bishop develops outside the pawn chain.",
    summaryZh: "黑方先走 c6 再走 d5。在推进变例中，黑方先将白格象出到 f5，再考虑走 e6。",
    line: ["e4", "c6", "d4", "d5", "e5", "Bf5"]
  }
] as const;

export const openings = lessons.map(({ line, ...lesson }) => {
  const rules = new ChessRules();
  const positions: { fen: string; san?: string; uci?: string }[] = [{ fen: rules.state().fen }];
  for (const move of line) {
    const { san, uci, fenAfter } = rules.makeMove(move);
    positions.push({ fen: fenAfter, san, uci });
  }
  return { ...lesson, positions };
});
