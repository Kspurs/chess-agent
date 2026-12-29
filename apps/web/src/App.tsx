import { useEffect, useRef, useState } from "react";
import { BookOpen, Boxes, Radar, ChevronRight, CircleUserRound, LayoutDashboard, MapPin, Menu, MessagesSquare, Puzzle, ScanSearch, Sparkles, Swords, X } from "lucide-react";
import { Accounts, type Connections } from "./Accounts.js";
import { AppearanceContext, BoardSettings, loadAppearance } from "./Appearance.js";
import { GameWorkspace } from "./GameWorkspace.js";
import { Meetups } from "./Meetups.js";
import { Community } from "./Community.js";
import { Coach, News, PuzzleWorkspace } from "./Learning.js";
import { OpeningExplorer } from "./OpeningExplorer.js";
import { Strength } from "./Strength.js";
import { requestJson } from "./index.js";
import "./styles.css";

const features = {
  news: ["棋手工作台", LayoutDashboard],
  play: ["在线对弈", Swords],
  review: ["对局复盘", ScanSearch],
  strength: ["棋力分析", Radar],
  puzzles: ["战术训练", Puzzle],
  openings: ["开局学习", BookOpen],
  coach: ["AI 教练", Sparkles],
  discover: ["棋友社区", MessagesSquare],
  meetups: ["线下约棋", MapPin],
  accounts: ["账号连接", CircleUserRound]
} as const;
type Feature = keyof typeof features;
const groups = [
  ["工作空间", ["news", "play", "review", "strength"]],
  ["训练", ["puzzles", "openings", "coach"]],
  ["发现", ["discover", "meetups"]]
] as const;

function currentFeature(): Feature {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("discover/")) return "discover";
  return Object.hasOwn(features, hash) ? hash as Feature : "news";
}

export function App() {
  const [feature, setFeature] = useState<Feature>(currentFeature);
  const [appearance, setAppearance] = useState(loadAppearance);
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState<Connections>({ lichessConnected: false });
  const [error, setError] = useState("");
  const drawer = useRef<HTMLDialogElement>(null);
  const label = features[feature][0];
  useEffect(() => {
    document.title = label + " · MetaChess";
    window.scrollTo(0, 0);
    drawer.current?.close();
  }, [label]);
  useEffect(() => {
    const onHashChange = () => setFeature(currentFeature());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  async function signIn(signal?: AbortSignal) {
    try {
      setError("");
      await requestJson("/v1/session", {}, signal);
      const status = await requestJson<Connections>("/v1/connection", undefined, signal);
      setConnection(status);
      setReady(true);
    } catch (reason) {
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "会话连接失败");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void signIn(controller.signal);
    return () => controller.abort();
  }, []);

  const close = () => drawer.current?.close();
  const navigation = <>
    <div className="brand-row">
      <a className="brand" href="#news" onClick={close}><img src="/knight.svg" alt="" />MetaChess</a>
      <button className="icon-button mobile" aria-label="关闭菜单" onClick={close}><X /></button>
    </div>
    <nav className="feature-nav" aria-label="网站导航">
      {groups.map(([group, ids]) => <div key={group}>
        <small>{group}</small>
        {ids.map((id) => {
          const [title, Icon] = features[id];
          return <a key={id} href={"#" + id} aria-current={feature === id ? "page" : undefined} onClick={close}>
            <Icon size={18} />{title}
          </a>;
        })}
      </div>)}
    </nav>
    <a className="accounts-entry" href="#accounts" onClick={close} aria-current={feature === "accounts" ? "page" : undefined}>
      <span className="avatar"><CircleUserRound size={20} /></span>
      <span><b>{connection.username ?? "账号连接"}</b><small>{connection.lichessConnected ? "Lichess 已连接" : "管理棋局平台"}</small></span>
      <ChevronRight size={16} />
    </a>
  </>;
  return <>
    <aside className="sidebar">{navigation}</aside>
    <dialog ref={drawer} className="drawer" aria-label="菜单" onClick={(event) => {
      if (event.clientX > event.currentTarget.getBoundingClientRect().right) close();
    }}>{navigation}</dialog>
    <main className="shell">
    <header className="topbar">
      <div className="crumb">
        <button className="icon-button mobile" aria-label="打开菜单" onClick={() => drawer.current?.showModal()}><Menu size={21} /></button>
        <Boxes size={16} className="desktop" /><span className="desktop">个人工作区</span>
        <strong className="mobile">MetaChess</strong><ChevronRight size={14} /><b>{label}</b>
      </div>
      <div className="status-group">
        {error ? <button onClick={() => void signIn()}>重新连接</button> :
          <span className={ready ? "online" : "connecting"}>{ready ? "服务在线" : "连接中"}</span>}
        <BoardSettings value={appearance} onChange={setAppearance} />
        <a className="icon-button" aria-label="账号连接" href="#accounts"><CircleUserRound size={19} /></a>
      </div>
    </header>
    <AppearanceContext.Provider value={appearance}>
    <div className="content">
    {error && <div className="error" role="alert">{error}</div>}
    {feature === "news" && <News />}
    {feature === "discover" && <Community ready={ready} />}
    {feature === "meetups" && <Meetups ready={ready} />}
    {feature === "openings" && <OpeningExplorer />}
    {feature === "accounts" && <Accounts connections={connection} ready={ready} onChange={setConnection} />}
    <Strength active={feature === "strength"} ready={ready} connections={connection} />
    <div hidden={feature !== "puzzles"}><PuzzleWorkspace ready={ready} /></div>
    <div hidden={feature !== "play" && feature !== "review"}>
      <GameWorkspace key={connection.username ?? String(connection.lichessConnected)}
        chessCom={connection.chessCom?.username} connected={connection.lichessConnected} ready={ready} playing={feature === "play"} reviewing={feature === "review"} />
    </div>
    <div className="feature-page" hidden={feature !== "coach"}><Coach ready={ready} /></div>
    </div>
    </AppearanceContext.Provider>
    </main>
  </>;
}
