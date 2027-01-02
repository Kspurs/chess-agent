import { ChessRules } from "@chess-agent/chess-domain";
import { fenToBoard, type OpeningLesson } from "./index.js";
import { plans, prompts } from "./opening-ideas.js";

type Position = OpeningLesson["positions"][number];
const names: Record<string, string> = { p: "兵", n: "马", b: "象", r: "车", q: "后", k: "王" };
const center = ["d4", "e4", "d5", "e5"];

function behind(origin: string, target: string, at: (square: string) => string) {
  const dx = Math.sign(target.charCodeAt(0) - origin.charCodeAt(0));
  const dy = Math.sign(Number(target[1]) - Number(origin[1]));
  let file = target.charCodeAt(0) + dx;
  let rank = Number(target[1]) + dy;
  while (file >= 97 && file <= 104 && rank >= 1 && rank <= 8) {
    const square = String.fromCharCode(file) + rank;
    if (at(square)) return square;
    file += dx;
    rank += dy;
  }
  return undefined;
}

function boardAt(fen: string) {
  const board = fenToBoard(fen);
  return (square: string) => board[8 - Number(square[1])]?.[square.charCodeAt(0) - 97] ?? "";
}

// Only describe geometric pressure. A pin or tactical reply can make an apparent capture impossible.
export function moveIntent(before: Position, after: Position, sequence: string) {
  const { san, uci } = after;
  if (!san || !uci) throw new Error("Missing opening move");
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const at = boardAt(after.fen);
  const was = boardAt(before.fen);
  const white = before.fen.split(" ")[1] === "w";
  const own = (piece: string) => white ? /[A-Z]/.test(piece) : /[a-z]/.test(piece);
  const rank = white ? "1" : "8";
  const second = white ? "2" : "7";
  const side = white ? "白" : "黑";
  const kind = at(to).toLowerCase();
  const piece = side + names[kind];
  const file = to.charAt(0);
  const describe = (square: string) => square + " " + names[at(square).toLowerCase()];
  const explain = (topic: keyof typeof prompts, title: string, purpose: string) =>
    ({ title, purpose: plans[sequence] ?? purpose, hint: prompts[topic] });

  if (san.endsWith("#")) return explain("mate", "将死", `${piece}走到 ${to} 后将死对方，王没有安全的退路，也无法靠挡将或吃子解围。`);
  if (san.startsWith("O-O")) {
    const long = san.startsWith("O-O-O");
    return explain(long ? "castleQueen" : "castleKing", long ? "长易位" : "短易位",
      `${side}王离开中心，转移到 ${to}。${side}车同时来到 ${long ? "d" : "f"}${rank}，省去单独调车的一个回合。` + (san.endsWith("+") ? "这一步还带将军。" : ""));
  }
  const attacks = new ChessRules(after.fen).attackedSquares(to);
  const enemies = attacks.filter(s => at(s) && !own(at(s)));
  const targets = enemies.filter(s => /[qrbn]/i.test(at(s)));
  const queen = targets.find(s => /q/i.test(at(s)));
  const pawn = enemies.find(s => /p/i.test(at(s)) && center.includes(s)) ?? enemies.find(s => /p/i.test(at(s)));
  const squares = attacks.filter(s => center.includes(s));
  const supported = squares.find(s => own(at(s)) && /p/i.test(at(s)));
  const influence = squares.length ? `，同时影响中心的 ${squares.join("、")} 格` : "";
  const previousCapture = before.san?.includes("x") && before.uci?.slice(2, 4) === to;
  const response = before.san?.endsWith("+") ? "这一步解除了将军。" : "";
  const captured = names[was(to).toLowerCase()] ?? "兵";
  if (san.endsWith("+")) {
    const extra = targets.length ? `还瞄准了 ${describe(queen ?? targets[0]!)}，要看对方能否在应将时兼顾它。` : "对方必须先应将，原来的出子计划可能要推迟。";
    return explain("check", "将军抢先", `${piece}${san.includes("x") ? "吃掉" + captured + "，落在" : "走到"} ${to} 后形成将军。${extra}`);
  }
  if (san.includes("x")) {
    const ep = !was(to);
    const action = ep ? `${piece}在 ${to} 吃过路兵，消除刚越过它的对兵`
      : `${piece}在 ${to} ${previousCapture ? "回吃" : "吃掉"}对方的${captured}`;
    const effect = targets.length ? `，落脚后还瞄准 ${describe(queen ?? targets[0]!)}`
      : influence || (kind === "p" ? `，改变了 ${from[0]} 线和 ${file} 线上的兵形` : "，减少对方在这一带的活动子力");
    if (previousCapture) return explain("takeBack", "回吃与重组", response + action + effect + "。");
    const topic = captured !== "兵" ? "exchange" : kind === "p" ? "pawnTrade" : "takePawn";
    return explain(topic, ep ? "吃过路兵" : topic === "exchange" ? "吃子换子" : topic === "pawnTrade" ? "改变兵形" : "取兵", response + action + effect + "。");
  }
  if (response) return explain("evade", "化解将军", `${piece}走到 ${to} ${kind === "k" ? "避开攻击" : "挡住将军的线路"}${influence}，让王脱离将军。`);
  if (/[brq]/.test(kind)) {
    for (const target of targets) {
      const back = behind(to, target, at);
      if (back && !own(at(back)) && /k/i.test(at(back))) {
        return explain("pinKing", "牵制", `${piece}从 ${to} 牵制 ${describe(target)}。它一旦离开这条线，就会露出身后 ${back} 的王，因此不能随意走开。`);
      }
    }
  }
  if (targets.length > 1) return explain("fork", "双重攻击", `${piece}在 ${to} 同时瞄准 ${targets.map(describe).join("、")}，给对方制造多个防守任务。`);
  if (targets.length) {
    const topic = queen ? "tempo" : kind === "p" ? "pawnKick" : "chase";
    return explain(topic, queen ? "攻击后" : kind === "p" ? "挺兵赶子" : "攻击" + names[at(targets[0]!).toLowerCase()],
      `${piece}在 ${to} 瞄准 ${describe(targets[0]!)}${influence}。若对方花一步撤退，${side}方就有时间继续布阵。`);
  }
  if (kind === "b" && pawn === (white ? "f7" : "f2")) {
    return explain("bishopAim", "瞄准王翼", `${piece}从 ${to} 沿斜线瞄准 ${white ? "f7" : "f2"} 兵，给后或马配合进攻提供目标。`);
  }
  if (pawn && kind !== "k") {
    if (kind === "p") return explain("break", "冲击兵形", `${piece}推到 ${to}，直接挑战 ${pawn} 兵。双方现在可以换兵打开线路，也可以暂时保留张力。`);
    const central = center.includes(pawn);
    return explain(central ? "counter" : "pressure", central ? "施压中心" : "攻击兵", `${piece}从 ${to} 盯住 ${pawn} 兵，让对手考虑是否要分出子力来守它。`);
  }
  if (kind === "p") {
    const ahead = at(file + (Number(to[1]) + (white ? 1 : -1)));
    const reach = attacks.length ? `，控制 ${attacks.join("、")}` : "";
    if (/p/i.test(ahead) && !own(ahead) && !(center.includes(to) && from[1] === second)) return explain("lock", "固定兵形", `${piece}推进到 ${to} 后与对兵顶住${reach}。这两枚兵都无法直接向前，突破要从旁边寻找。`);
    if (supported) return explain("pawnSupport", "巩固中心", `${piece}在 ${to} 支援 ${supported} 兵，若对手在那里换兵，就多了一种用兵回吃的可能。`);
    if (center.includes(to)) return explain("center", "占据中心", `${piece}占据 ${to}${reach}，压缩对方马和象的活动空间。`);
    if (squares.length) return explain("flankCenter", "侧击中心", `${piece}从 ${to} 控制 ${squares.join("、")}，增加对手在中心立足的难度。`);
    const ally = attacks.find(s => own(at(s)) && /p/i.test(at(s)));
    if (ally) return explain("pawnChain", "巩固兵链", `${piece}推到 ${to}，从侧后方保护 ${ally} 兵，让它在前方更容易站稳。`);
    const bishop = at((file === "g" ? "f" : "c") + rank);
    if (/[bg]/.test(file) && from[1] === second && Math.abs(Number(to[1]) - Number(second)) === 1 && own(bishop) && /b/i.test(bishop)) {
      return explain("fianchettoReady", "准备侧翼出象", `${piece}前进到 ${to}，给象腾出 ${from}，准备从侧翼沿长斜线影响中心。`);
    }
    const deep = white ? Number(to[1]) >= 5 : Number(to[1]) <= 4;
    const edge = /[ah]/.test(file);
    return explain(deep ? "advance" : edge ? "rookPawn" : /[bg]/.test(file) ? "pawnWing" : "pawnMove",
      deep ? "深入对方半场" : edge ? "限制落点" : "争取空间", `${piece}推进到 ${to}${reach}，限制对方棋子在附近落脚。`);
  }
  if (supported) return explain("guard", "支援中心", `${piece}在 ${to} 保护 ${supported} 兵，帮助${side}方维持中心的立足点。`);
  if (kind === "n") {
    const developing = from[1] === rank && /[bg]/.test(from[0]!);
    if (squares.length) return explain("knightCenter", "争夺中心", `${piece}来到 ${to}，控制 ${squares.join("、")}，让对方更难把棋子安放在中心。`);
    const forward = attacks.filter(s => white ? s[1]! > to[1]! : s[1]! < to[1]!);
    return explain(developing ? "knightOut" : "knightMove", developing ? "出动马" : "调动马",
      `${piece}转到 ${to}，改变下一跳的方向。可以重点观察它对 ${(forward.length ? forward : attacks).join("、")} 的控制。`);
  }
  if (kind === "b") {
    if (/[bg]/.test(file) && to[1] === second) return explain("fianchetto", "侧翼出象", `${piece}在 ${to} 占据长斜线，等中心的兵和子力移开，作用就能延伸到另一翼。`);
    const developing = from[1] === rank && /[cf]/.test(from[0]!);
    const ray = [...attacks].sort((a, b) => Math.abs(Number(b[1]) - Number(to[1])) - Math.abs(Number(a[1]) - Number(to[1])))[0];
    return explain(developing ? "bishopOut" : "bishopMove", developing ? "出动象" : "调整斜线",
      `${piece}来到 ${to}，${developing ? "为底线其他棋子让路" : "调整活动方向"}。沿着 ${to} 到 ${ray} 的斜线看，它能${own(at(ray!)) ? "保护 " + describe(ray!) : "影响沿途的格子"}。`);
  }
  if (kind === "r") {
    const pawns = Array.from("12345678", r => at(file + r)).filter(p => /p/i.test(p));
    if (!pawns.length) return explain("rookOpen", "占据开放线", `${piece}来到 ${to}，${file} 线上没有兵挡路，适合寻找深入对方阵地的机会。`);
    if (!pawns.some(own)) return explain("rookHalf", "利用半开放线", `${piece}来到 ${to}，${file} 线上没有己方兵，有机会配合其他棋子向这条线上的对兵施压。`);
    return explain("rookMove", "调车支援", `${piece}调到 ${to}，在 ${file} 线上接应己方兵，为将来换兵开线做准备。`);
  }
  if (kind === "k") return explain("kingMove", "调整王位", `${piece}转到 ${to}，改变王的防守范围。现在尤其要留意对方能否从附近的线路将军。`);
  const ally = attacks.find(s => own(at(s)) && !/k/i.test(at(s)));
  return explain(sequence.split(" ").length <= 10 ? "queenEarly" : "queenMove", "调动后",
    `${piece}来到 ${to}${influence}，${ally ? "从新的角度支援 " + describe(ally) : "准备利用新的直线和斜线配合其他棋子"}。`);
}

export function lineIntents(positions: OpeningLesson["positions"]) {
  let sequence = "";
  return positions.slice(1).map((position, index) => {
    sequence += (index ? " " : "") + position.san;
    return moveIntent(positions[index]!, position, sequence);
  });
}
