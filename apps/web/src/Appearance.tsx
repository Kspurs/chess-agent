import { createContext, useRef, type ReactNode } from "react";
import { Check, Palette, X } from "lucide-react";
import { defaultPieces, type PieceRenderObject } from "react-chessboard";

export const palettes = {
  green: ["经典绿", "#ebecd0", "#739552"],
  wood: ["胡桃木", "#f4dfbe", "#ae7956"],
  ocean: ["海蓝", "#e4eef6", "#7293ae"],
  grape: ["紫藤", "#f1e9fc", "#9783b7"],
  sand: ["琥珀", "#fff0d5", "#d4994f"],
  slate: ["石墨", "#e5e7eb", "#7d8591"]
} as const;
const shapes = { classic: "经典", modern: "几何", seal: "徽章" };
export type Appearance = { palette: keyof typeof palettes; shape: keyof typeof shapes };
export const initialAppearance: Appearance = { palette: "green", shape: "classic" };
export const AppearanceContext = createContext(initialAppearance);
const key = "metachess.appearance.v1";

export function loadAppearance(): Appearance {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof value?.palette === "string" && Object.hasOwn(palettes, value.palette)
      && typeof value.shape === "string" && Object.hasOwn(shapes, value.shape)) {
      return { palette: value.palette, shape: value.shape };
    }
  } catch { /* Storage may be disabled. */ }
  return initialAppearance;
}

const silhouettes: Record<string, ReactNode> = {
  P: <><path d="M14 38V35Q21 29 20 22H28Q27 29 34 35V38Z" /><circle cx="24" cy="15" r="8" /></>,
  R: <path d="M14 37L16 20L10 16V7H17V12H21V7H27V12H31V7H38V16L32 20L34 37ZM16 20H32" />,
  B: <><path d="M13 37L20 25Q10 18 24 6L28 10L22 18L30 13Q36 20 28 25L35 37ZM18 26H30" /><circle cx="24" cy="6" r="2.3" /></>,
  N: <path d="M13 37Q13 29 25 22L24 18L13 25L7 21L16 11L16 5L22 9Q38 9 36 37Z M18 15H19" />,
  K: <><path d="M24 4V15M19 9H29" strokeWidth="3.6" /><path d="M14 37L10 22Q9 11 24 17Q39 11 38 22L34 37ZM13 30H35" /></>,
  Q: <><path d="M14 37L7 13L18 23L24 8L30 23L41 13L34 37ZM13 31H35" />
    <circle cx="7" cy="12" r="2.8" /><circle cx="24" cy="7" r="2.8" /><circle cx="41" cy="12" r="2.8" /></>
};

function makeSet(seal: boolean): PieceRenderObject {
  return Object.fromEntries(Object.keys(defaultPieces).map((piece) => {
    const white = piece.startsWith("w");
    const ink = "#20283c";
    const fill = white ? "#fffdf6" : ink;
    const contrast = white ? ink : "#fffdf6";
    return [piece, function Glyph() {
      return <svg width="100%" height="100%" viewBox="0 0 48 48" aria-hidden="true">
        {seal && <>
          <circle cx="24" cy="24" r="20.5" fill={fill} stroke={ink} strokeWidth="1.5" />
          <circle cx="24" cy="24" r="17.5" stroke={white ? "#bd9159" : "#e2bb81"} fill="none" />
        </>}
        <g transform={seal ? "translate(9 9) scale(.625)" : undefined} strokeLinejoin="round" strokeLinecap="round"
          strokeWidth={seal ? 1.5 : 2.2} stroke={seal ? contrast : ink} fill={seal ? contrast : fill}>
          {silhouettes[piece.slice(1)]}
          <path d="M10 42L12 36H36L38 42Z" />
          {!white && !seal && <path d="M14 36H34" stroke="#a4aec4" strokeWidth="1.5" />}
        </g>
      </svg>;
    }];
  }));
}
export const pieceSets = { classic: defaultPieces, modern: makeSet(false), seal: makeSet(true) };

export function BoardSettings({ value, onChange }: { value: Appearance; onChange: (next: Appearance) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [, light, dark] = palettes[value.palette];
  const pieces = pieceSets[value.shape];
  function update(next: Appearance) {
    onChange(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep the in-memory selection. */ }
  }
  return <>
    <button className="icon-button appearance-trigger" title="棋盘外观" aria-label="棋盘外观" onClick={() => dialog.current?.showModal()}>
      <Palette size={19} />
    </button>
    <dialog ref={dialog} className="appearance" aria-labelledby="appearance-title" onClick={(event) => {
      if (event.target === event.currentTarget) dialog.current?.close();
    }}>
      <div>
        <div className="panel-title"><h2 id="appearance-title">棋盘外观</h2>
          <button className="icon-button" aria-label="关闭外观设置" onClick={() => dialog.current?.close()}><X size={19} /></button>
        </div>
        <div className="piece-preview" aria-hidden="true">
          {["bR","bN","bB","bQ","bK","bP","wP","wK","wQ","wB","wN","wR"].map((code, i) => {
            const Piece = pieces[code]!;
            return <div key={code} style={{ background: (i + Number(i >= 6)) % 2 ? dark : light }}><Piece /></div>;
          })}
        </div>
        <h3>棋盘配色</h3>
        <div className="appearance-options">
          {(Object.keys(palettes) as Appearance["palette"][]).map((palette) => {
            const [title, a, b] = palettes[palette];
            return <button key={palette} aria-pressed={value.palette === palette} onClick={() => update({ ...value, palette })}>
              <i style={{ background: "repeating-conic-gradient(" + a + " 0 25%, " + b + " 25% 50%)" }} />{title}
            </button>;
          })}
        </div>
        <h3>棋子造型</h3>
        <div className="appearance-options">
          {(Object.keys(shapes) as Appearance["shape"][]).map((shape) => {
            const Knight = pieceSets[shape].bN!;
            return <button key={shape} aria-pressed={value.shape === shape} onClick={() => update({ ...value, shape })}>
              <span><Knight /></span>{shapes[shape]}
            </button>;
          })}
        </div>
        <div className="panel-title">
          <button onClick={() => update(initialAppearance)}>恢复默认</button>
          <button className="primary" onClick={() => dialog.current?.close()}><Check size={16} />完成</button>
        </div>
      </div>
    </dialog>
  </>;
}
