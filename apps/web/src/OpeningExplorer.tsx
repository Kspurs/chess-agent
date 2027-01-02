import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpDown, BookOpen, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, GitBranch, Search, Sparkles, X } from "lucide-react";
import { Board, START_FEN } from "./Board.js";
import { continuations, indexLines, linePositions, matchesOpening, normalizeSearch, variationName, type OpeningLine } from "./opening-library.js";
import { lineIntents } from "./opening-intent.js";
import { useLibrary } from "./Learning.js";
import type { OpeningLesson } from "./index.js";
import "./openings.css";

const recommended = [
  "Giuoco Piano", "Giuoco Pianissimo", "Two Knights Defense", "Evans Gambit", "Classical Variation",
  "Najdorf Variation", "Dragon Variation", "Accelerated Dragon", "Scheveningen Variation", "Alapin Variation",
  "Taimanov Variation", "Berlin Defense", "Morphy Defense", "Closed", "Open", "Exchange Variation",
  "Advance Variation", "Tarrasch Variation", "Winawer Variation", "Panov Attack", "Main Line"
];

function featured(lesson: OpeningLesson): OpeningLine {
  return { familyId: lesson.id, eco: lesson.eco, name: lesson.name, moves: lesson.positions.slice(1).map((p) => p.san).join(" ") };
}

export function OpeningExplorer() {
  const lessons = useLibrary<OpeningLesson>("/v1/openings");
  const library = useLibrary<OpeningLine>("/v1/openings/lines");
  const [selection, setSelection] = useState<OpeningLine>();
  const [step, setStep] = useState<number>();
  const [flipped, setFlipped] = useState(false);
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState("");
  const [limit, setLimit] = useState(35);
  const catalog = useRef<HTMLDialogElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const entries = useMemo(() => indexLines(lessons.data?.items ?? [], library.data?.items ?? []), [lessons.data, library.data]);
  const families = lessons.data?.items;
  const lesson = families?.find((item) => item.id === selection?.familyId) ?? families?.[0];
  const example = lesson && featured(lesson);
  const current = selection ?? entries.find((item) => item.moves === example?.moves) ?? example;
  const positions = useMemo(() => selection ? linePositions(selection) : lesson?.positions, [selection, lesson]);
  const intents = useMemo(() => lineIntents(positions ?? []), [positions]);
  const last = (positions?.length ?? 1) - 1;
  const at = Math.min(last, step ?? last);
  const position = positions?.[at];
  const intent = intents[at - 1];
  const moveLabel = at ? Math.ceil(at / 2) + (at % 2 ? ". " : "... ") + position?.san : "初始局面";
  const branches = useMemo(() => continuations(entries, current?.moves ?? "", at), [entries, current?.moves, at]);
  const variations = useMemo(() => {
    const rank = (line: OpeningLine) => {
      if (line.moves === example?.moves) return -2;
      const index = recommended.indexOf(line.name.split(": ")[1] ?? "");
      return index === -1 ? recommended.length : index;
    };
    return entries.filter((item) => item.familyId === lesson?.id).sort((a, b) => rank(a) - rank(b));
  }, [entries, lesson, example?.moves]);
  const normalized = normalizeSearch(query);
  const results = useMemo(() => {
    const source = family ? variations : entries;
    return normalized ? source.filter((item) => matchesOpening(item, normalized)) : source;
  }, [family, variations, entries, normalized]);
  const related = [];
  const seen = new Set([current?.name]);
  for (const line of variations) {
    if (seen.has(line.name)) continue;
    seen.add(line.name);
    related.push(line);
    if (related.length === 4) break;
  }
  function choose(line: OpeningLine, ply?: number) {
    setSelection(line);
    setStep(ply);
    catalog.current?.close();
    if (window.matchMedia("(max-width: 780px)").matches) window.scrollTo(0, 0);
  }
  function browse(scope = "") {
    setFamily(scope);
    setQuery("");
    setLimit(35);
    catalog.current?.showModal();
    searchBox.current?.focus();
  }
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]") || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowLeft") setStep(Math.max(0, at - 1));
      if (event.key === "ArrowRight") setStep(Math.min(last, at + 1));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, last]);

  const row = (line: (typeof entries)[number], showFamily = false) =>
    <button key={line.moves} className="line-choice" aria-pressed={current?.moves === line.moves} onClick={() => choose(line)}>
      <span>{line.eco}</span>
      <span><b>{showFamily && line.label !== line.lesson.nameZh ? line.lesson.nameZh + " · " : ""}{line.label}</b>
        <small>{line.moves}</small></span><ChevronRight size={15} />
    </button>;

  return <section className="workspace opening-workspace">
    <div className="board-panel">
      <div className="opening-head">
        <h2>{lesson?.nameZh ?? "开局学习"}</h2>
        <button aria-label="翻转棋盘" title="翻转棋盘" className="icon-button" onClick={() => setFlipped(!flipped)}><ArrowUpDown size={17} /></button>
        <button className="primary" onClick={() => browse()}><Search size={15} />开局库</button>
      </div>
      <Board fen={position?.fen ?? START_FEN} lastMove={position?.uci} orientation={flipped ? "black" : "white"} />
      <div className="variation-nav study-steps">
        <button aria-label="回到开局" disabled={!at} onClick={() => setStep(0)}><ChevronsLeft size={16} /></button>
        <button aria-label="上一步" disabled={!at} onClick={() => setStep(at - 1)}><ChevronLeft size={16} /></button>
        <span aria-live="polite">{moveLabel} <small>{at} / {last}</small></span>
        <button aria-label="下一步" disabled={at >= last} onClick={() => setStep(at + 1)}><ChevronRight size={16} /></button>
        <button aria-label="到最后一步" disabled={at >= last} onClick={() => setStep(last)}><ChevronsRight size={16} /></button>
      </div>
    </div>
    <div className="feature-panel study-panel">
      {(lessons.loading || library.loading) && <p role="status">正在加载开局…</p>}
      {(lessons.error || library.error) && <button onClick={() => { lessons.refresh(); library.refresh(); }}>重新加载开局库</button>}
      {lesson && current && <>
        <aside className="opening-intent" aria-label="AI 着法讲解" aria-live="polite" aria-atomic="true">
          <h3><Sparkles size={16} aria-hidden />AI 讲解<span>{moveLabel}</span>{intent?.title}</h3>
          {intent ? <>
            <p>{intent.purpose}</p>
            <div className="intent-question"><b>想一想</b>{intent.hint}</div>
          </> : <p>点击下一步或选择下方的着法，看看双方每一步想做什么。</p>}
        </aside>
        <div className="lesson-name"><BookOpen size={16} />{lesson.name}<small>{current.eco}</small></div>
        <p>{lesson.summaryZh ?? lesson.summary}</p>
        <div className="study-line">
          <h3>{variationName(current, lesson)}</h3>
          {current.name !== lesson.name && variationName(current, lesson) !== current.name.slice(lesson.name.length + 2) &&
            <small>{current.name.slice(lesson.name.length + 2)}</small>}
          {current.note && <p className="branch-note">{current.note}</p>}
          <div className="opening-moves" aria-label="开局着法">
            {positions?.slice(1).map((entry, i) => <button aria-pressed={i + 1 === at} key={i}
              onClick={() => setStep(i + 1)}>{i % 2 === 0 ? `${i / 2 + 1}. ` : ""}{entry.san}</button>)}
          </div>
        </div>
        {!!branches.size && <div className="study-branches">
          <h3><GitBranch size={15} />{at % 2 ? "黑方" : "白方"}可选续着</h3>
          <div className="opening-moves">{[...branches].map(([san, line]) =>
            <button key={san} aria-pressed={line.moves === current.moves} title={line.name}
              onClick={() => choose(line, at + 1)}>{san}</button>)}</div>
        </div>}
        <div className="study-related">
          <div className="panel-title"><h3>同系路线</h3>
            <button disabled={!variations.length} onClick={() => browse(lesson.id)}>全部 {variations.length} 条<ChevronRight size={14} /></button>
          </div>
          {related.map((line) => row(line))}
          {variations.length <= 1 && <button onClick={() => browse()}>浏览其他开局</button>}
        </div>
      </>}
    </div>
    <dialog ref={catalog} className="opening-library" aria-label="开局库" onClick={(e) => {
      if (e.target === e.currentTarget) catalog.current?.close();
    }}>
      <div>
        <div className="panel-title"><h2>{family ? lesson?.nameZh : "开局库"}</h2>
          <small>{families?.length ?? 0} 个开局 · {entries.length} 条路线</small>
          <button className="icon-button" aria-label="关闭开局库" onClick={() => catalog.current?.close()}><X size={18} /></button>
        </div>
        <label><Search size={16} /><input ref={searchBox} type="search" value={query} aria-label="搜索开局"
          placeholder={family ? "在本开局中搜索变例" : "开局、变例、ECO 或走法，如 1.e4 c5"}
          onChange={(e) => { setQuery(e.target.value); setLimit(35); }} /></label>
        <div className="panel-title">
          <h3>{query || family ? results.length + " 条匹配路线" : "选择开局"}</h3>
          {(family || query) && <button onClick={() => { setQuery(""); setFamily(""); setLimit(35); }}>全部开局</button>}
        </div>
        <div className="catalog-scroll" key={family + ":" + query}>
          {!family && !query ? families?.map((item) =>
            <button key={item.id} className="line-choice" aria-pressed={lesson?.id === item.id}
              onClick={() => choose(entries.find((entry) => entry.moves === featured(item).moves) ?? featured(item))}>
              <span>{item.eco}</span><span><b>{item.nameZh}</b><small>{item.name}</small></span>
              <ChevronRight size={15} />
            </button>) : <>
            {results.slice(0, limit).map((line) => row(line, !family))}
            {!results.length && <p>没有找到路线，试试英文名称、ECO 编号或走法。</p>}
            {results.length > limit && <button onClick={() => setLimit(limit + 35)}>加载更多</button>}
          </>}
        </div>
        <small>路线来源：<a href="https://github.com/lichess-org/chess-openings" target="_blank" rel="noreferrer">Lichess · CC0</a></small>
      </div>
    </dialog>
  </section>;
}
