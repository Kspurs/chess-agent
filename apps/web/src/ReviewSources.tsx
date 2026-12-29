import { useEffect, useRef, useState } from "react";
import { FileUp, RefreshCw, Search } from "lucide-react";
import { requestJson, type GameView } from "./index.js";
import "./review-sources.css";

const labels = { lichess: "Lichess", chesscom: "Chess.com", pgn: "导入 PGN" };
export type ReviewSource = keyof typeof labels;

export function ReviewSources({ source, choose, linked, busy, current, open }: {
  source: ReviewSource; choose: (source: ReviewSource) => void; linked: string | undefined;
  busy: boolean; current: GameView | undefined; open: (game: GameView) => void;
}) {
  const [name, setName] = useState<string>();
  const [pgn, setPgn] = useState("");
  const [color, setColor] = useState("white");
  const [items, setItems] = useState<GameView[]>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const username = name ?? linked ?? "";
  const disabled = busy || loading;
  const details = current?.imported;

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setLoading(true);
    try { await action(controller.signal); }
    catch (e) { setError(e instanceof Error ? e.message : "未能载入棋谱，请重试。"); }
    finally { pending.current = null; setLoading(false); }
  }
  function select(game: GameView) {
    setError("");
    setEditing(false);
    open(game);
  }
  return <div className="review-sources">
    <div className="segments" role="group" aria-label="复盘来源">
      {(Object.keys(labels) as ReviewSource[]).map(key => <button key={key} disabled={disabled}
        aria-pressed={key === source} onClick={() => {
          if (source !== key) { setError(""); setEditing(false); choose(key); }
        }}>{labels[key]}</button>)}
    </div>
    {details && <div className="import-caption">
      <strong>{details.white} vs {details.black}</strong>
      <button disabled={disabled} onClick={() => { setEditing(!editing); setError(""); }}>
        <RefreshCw size={14} />{editing ? "收起" : "换一局"}
      </button>
    </div>}
    {(!details || editing) && source === "chesscom" && <>
      <form onSubmit={e => {
        e.preventDefault();
        void run(async signal => {
          setItems(undefined);
          const data = await requestJson<{ items: GameView[] }>("/v1/review-imports/chesscom", { username }, signal);
          setItems(data.items);
        });
      }}>
        <input aria-label="Chess.com 用户名" placeholder="Chess.com 用户名" autoCapitalize="none"
          value={username} maxLength={64} autoComplete="off" spellCheck={false} disabled={disabled}
          onChange={e => { setName(e.target.value); setItems(undefined); setError(""); }} />
        <button className="primary" disabled={disabled || !username.trim()}><Search size={15} />{loading ? "读取中…" : "获取对局"}</button>
      </form>
      {!items && <small>输入公开用户名，查看最近最多 50 局已结束的标准对局。</small>}
      {items && (items.length === 0 ? <p>未找到已结束的公开标准对局。</p> : <>
        <small>最近 {items.length} 局 · 选择一局开始复盘</small>
        <div className="import-list">
          {items.map(game => {
            const info = game.imported!;
            const white = game.orientation === "white";
            const result = game.result === "1/2-1/2" ? "和" : (game.result === "1-0") === white ? "胜" : "负";
            return <button key={game.id} disabled={disabled} onClick={() => select(game)}>
              <span><b>vs {white ? info.black : info.white}</b>
                <small>{new Date(info.playedAt!).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })} · {Math.ceil(game.moves.length / 2)} 回合</small>
              </span>
              <span>执{white ? "白" : "黑"} · {result}</span>
            </button>;
          })}
        </div>
      </>)}
    </>}
    {(!details || editing) && source === "pgn" && <>
      <small>粘贴一盘已结束的标准对局，或选择 PGN 文件（最多 64 KB）。</small>
      <textarea rows={5} spellCheck={false} aria-label="PGN 棋谱" placeholder="1. e4 e5 2. Nf3 Nc6 …"
        disabled={disabled} value={pgn} onChange={e => { setPgn(e.target.value); setError(""); }} />
      <div className="import-options">
        <label><FileUp size={15} />选择文件<input type="file" accept=".pgn,.txt,application/x-chess-pgn,text/plain"
          disabled={disabled} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void run(async () => {
              setPgn("");
              if (file.size > 65536) throw new Error("文件过大，请选择不超过 64 KB 的棋谱。");
              setPgn(await file.text());
            });
          }} /></label>
        <select value={color} disabled={disabled} aria-label="复盘视角" onChange={e => setColor(e.target.value)}>
          <option value="white">我执白方</option><option value="black">我执黑方</option>
        </select>
      </div>
      <button className="primary" disabled={disabled || !pgn.trim()} onClick={() => void run(async signal => {
        if (new Blob([pgn]).size > 65536) throw new Error("棋谱过长，请只保留一盘不超过 64 KB 的对局。");
        select(await requestJson<GameView>("/v1/review-imports/pgn", { pgn, color }, signal));
      })}>{loading ? "正在读取…" : "载入棋谱"}</button>
    </>}
    {error && <p role="alert" className="error">{error}</p>}
  </div>;
}
