import { ChessRules } from "@chess-agent/chess-domain";
import type { OpeningLesson } from "./index.js";

export interface OpeningLine {
  familyId: string;
  eco: string;
  name: string;
  moves: string;
  note?: string;
}

// Keep the original English names for searching and disambiguating sub-variations.
const variationNames: Record<string, string> = {
  "Giuoco Piano": "平静开局", "Giuoco Pianissimo": "慢意大利", "Two Knights Defense": "双马防御",
  "Evans Gambit": "埃文斯弃兵", "Fried Liver Attack": "炸肝攻击", "Hungarian Defense": "匈牙利防御",
  "Morphy Defense": "墨菲防御", "Berlin Defense": "柏林防御", "Marshall Attack": "马歇尔攻击",
  "Open": "开放变例", "Closed": "封闭变例", "Exchange Variation": "兑换变例", "Classical Variation": "古典变例",
  "Najdorf Variation": "纳道尔夫变例", "Dragon Variation": "龙式变例", "Accelerated Dragon": "加速龙式",
  "Hyperaccelerated Dragon": "超加速龙式", "Scheveningen Variation": "舍维宁根变例", "Kan Variation": "卡恩变例",
  "Alapin Variation": "阿拉平变例", "Taimanov Variation": "泰马诺夫变例", "Sveshnikov Variation": "斯维什尼科夫变例",
  "Sveshnikov System": "斯维什尼科夫体系", "Rossolimo Variation": "罗索里莫变例", "English Attack": "英国攻击",
  "Yugoslav Attack": "南斯拉夫攻击", "Grand Prix Attack": "大奖赛攻击", "Smith-Morra Gambit": "史密斯–莫拉弃兵",
  "Advance Variation": "推进变例", "Winawer Variation": "维纳维尔变例", "Tarrasch Variation": "塔拉什变例",
  "Panov Attack": "帕诺夫攻击", "Rubinstein Variation": "鲁宾斯坦变例", "Rubinstein System": "鲁宾斯坦体系",
  "Short Variation": "肖特变例", "Slav Defense": "斯拉夫防御", "London System": "伦敦体系",
  "Accelerated London System": "加速伦敦体系", "Vienna Gambit": "维也纳弃兵", "Sämisch Variation": "萨米什变例",
  "Modern Variations": "现代变例", "Modern Variation": "现代变例", "Main Line": "主线",
  "Normal Variation": "常规变例", "Normal Defense": "常规防御", "Fianchetto Variation": "侧翼出象变例",
  "Four Knights Variation": "四马变例", "Two Knights Variation": "双马变例", "King's English Variation": "逆西西里",
  "Orthodox Defense": "正统防御", "Stonewall Variation": "石墙变例", "Leningrad Variation": "列宁格勒变例"
};

export function variationName(line: OpeningLine, lesson: OpeningLesson) {
  const suffix = line.name.slice(lesson.name.length).replace(/^[:,] /, "");
  if (!suffix) return lesson.nameZh ?? lesson.name;
  return suffix.split(", ").map((part) => variationNames[part] ?? part).join(" · ");
}

export function linePositions(line: OpeningLine): OpeningLesson["positions"] {
  const rules = new ChessRules();
  return [{ fen: rules.state().fen }, ...line.moves.split(" ").map((move) => {
    const { fenAfter, san, uci } = rules.makeMove(move);
    return { fen: fenAfter, san, uci };
  })];
}

export function normalizeSearch(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f’'–-]/g, "")
    .replace(/\d+\.+/g, " ").trim().replace(/\s+/g, " ");
}

export function indexLines(lessons: OpeningLesson[], lines: OpeningLine[]) {
  const byId = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  return lines.flatMap((line) => {
    const lesson = byId.get(line.familyId);
    if (!lesson) return [];
    const label = variationName(line, lesson);
    const search = normalizeSearch([line.eco, lesson.nameZh, line.name, label].join(" "));
    return [{ ...line, lesson, label, search }];
  }).sort((a, b) => a.moves.length - b.moves.length);
}

export function matchesOpening(line: ReturnType<typeof indexLines>[number], query: string) {
  const terms = query.split(" ");
  const moves = terms.filter((term) => /^(?:[kqrbn]?[a-h]?[1-8]?x?[a-h][1-8][+#]?|oo[o]?)$/.test(term));
  if (moves.length && !(" " + normalizeSearch(line.moves) + " ").includes(" " + moves.join(" ") + " ")) return false;
  return terms.every((term) => moves.includes(term) || line.search.includes(term));
}

export function continuations(lines: OpeningLine[], active: string, step: number) {
  const san = active.split(" ");
  const prefix = step ? san.slice(0, step).join(" ") + " " : "";
  const choices = new Map<string, OpeningLine>();
  for (const line of lines) {
    if (!line.moves.startsWith(prefix)) continue;
    const next = line.moves.slice(prefix.length).split(" ")[0];
    if (!next) continue;
    const old = choices.get(next);
    if (!old || line.moves === active || (old.moves !== active && line.moves.length < old.moves.length)) {
      choices.set(next, line);
    }
  }
  return choices;
}
