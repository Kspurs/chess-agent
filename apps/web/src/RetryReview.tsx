import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpDown, ChevronLeft, ChevronRight, RotateCcw, X } from "lucide-react";
import { ChessRules } from "@chess-agent/chess-domain";
import { Board } from "./Board.js";
import { engineValue } from "./move-grades.js";
import { assessMove, bestLesson, scoreText, type Challenge } from "./retry-moves.js";
import "./retry-review.css";

export function RetryReview({ exercises, startPly }: { exercises: readonly Challenge[]; startPly: number }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [queue, setQueue] = useState<Challenge[]>([]);
  const [index, setIndex] = useState(0);
  const current = queue[index];
  const reveal = () => dialog.current?.scrollTo({ top: 0 });
  function open() {
    const start = Math.max(0, exercises.findIndex(item => item.ply === startPly));
    setQueue([...exercises.slice(start), ...exercises.slice(0, start)]);
    setIndex(0);
    dialog.current?.showModal();
  }

  return <>
    <button className="retry-launch" onClick={open}><RotateCcw size={16} />重试失误 · {exercises.length} 处</button>
    <dialog className="retry-dialog" ref={dialog} aria-label="重试失误" onClose={() => setQueue([])}>
      {current && <Exercise reveal={reveal} key={current.ply} item={current} progress={index + 1 + " / " + queue.length}
        next={index + 1 < queue.length ? () => { reveal(); setIndex(index + 1); } : undefined}
        close={() => dialog.current?.close()} />}
    </dialog>
  </>;
}

function Exercise({ item, progress, next, close, reveal }: {
  reveal: () => void;
  item: Challenge; progress: string; next: (() => void) | undefined; close: () => void;
}) {
  const { before, played, actual, ply } = item;
  const [flipped, setFlipped] = useState(false);
  const [attempt, setAttempt] = useState<ReturnType<ChessRules["makeMove"]>>();
  const [result, setResult] = useState<Awaited<ReturnType<typeof assessMove>>>();
  const [error, setError] = useState("");
  const [step, setStep] = useState<number>();
  const [revision, setRevision] = useState(0);
  const lesson = useMemo(() => bestLesson(item), [item]);
  const side = before.perspective === "white" ? "白方" : "黑方";
  const opposite = before.perspective === "white" ? "black" : "white";
  const visible = step === undefined ? attempt : lesson.line[step - 1];

  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    void assessMove(item, attempt.uci, controller.signal).then(value => {
      if (!controller.signal.aborted) setResult(value);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "未能获取评分。");
    });
    return () => controller.abort();
  }, [attempt, item, revision]);

  function showStep(value?: number) {
    setStep(value);
    reveal();
  }

  function reset() {
    setAttempt(undefined);
    setResult(undefined);
    setError("");
    showStep(undefined);
  }

  return <>
    <header>
      <h2>重试失误 <small>{progress}</small></h2>
      <button aria-label="翻转练习棋盘" onClick={() => setFlipped(!flipped)}><ArrowUpDown size={16} /></button>
      <button aria-label="退出练习" onClick={close}><X size={18} /></button>
    </header>
    <div className="retry-layout">
      <Board fen={visible?.fenAfter ?? before.fen} orientation={flipped ? opposite : before.perspective}
        lastMove={visible?.uci} bestMove={step === 0 ? item.best : undefined}
        onMove={attempt ? undefined : uci => setAttempt(new ChessRules(before.fen).makeMove(uci))} />
      <div className="retry-panel">
        <small>第 {Math.ceil(ply / 2)} 回合 · {side}视角</small>
        {!attempt ? <>
          <h2>轮到{side}，你会怎么走？</h2>
          <p>在棋盘上重新走一步。先检查将军、吃子和对方的威胁。</p>
          <small>练习不会修改实战棋谱。</small>
        </> : <div className="retry-feedback" aria-live="polite">
          {result ? <>
            <h2>{result.title}</h2>
            <p>{result.detail}</p>
            <div className="retry-scores">
              <div>实战<b>{played.san}</b>{scoreText(-engineValue(actual))}</div>
              <div>重试<b>{attempt.san}</b>{scoreText(result.value)}</div>
              <div>最佳<b>{lesson.line[0]!.san}</b>{scoreText(engineValue(before))}</div>
            </div>
            <small>评分以{side}为准 · 正值表示{side}占优</small>
          </> : error ? <>
            <p className="error" role="alert">评分暂不可用。{error}</p>
            <button onClick={() => { setError(""); setStep(undefined); setRevision(revision + 1); }}>重新评分</button>
          </> : <p role="status">Stockfish 正在分析 {attempt.san}…</p>}
        </div>}
        <div className="retry-controls">
          {attempt && <button onClick={reset}><RotateCcw size={15} />再试一次</button>}
          <button className={result ? "primary" : ""} onClick={next ?? close}>
            {next ? result ? "下一处失误" : "跳过此题" : result ? "完成练习" : "返回复盘"}
          </button>
        </div>
        {(result || error) && <>
          <h3>为什么选 {lesson.line[0]!.san}？</h3>
          <p>{lesson.text}</p>
          <div className="retry-line" aria-label="最佳变化">
            <button aria-pressed={step === 0} onClick={() => showStep(0)}>落子前</button>
            {lesson.line.map((move, i) => <button key={i} aria-pressed={step === i + 1} onClick={() => showStep(i + 1)}>
              {move.san}
            </button>)}
          </div>
          {step !== undefined && <div className="retry-controls">
            <button aria-label="变化上一步" disabled={!step} onClick={() => showStep(step - 1)}><ChevronLeft size={16} /></button>
            <button onClick={() => showStep(undefined)}>回到重试着法</button>
            <button aria-label="变化下一步" disabled={step === lesson.line.length} onClick={() => showStep(step + 1)}><ChevronRight size={16} /></button>
          </div>}
        </>}
      </div>
    </div>
  </>;
}
