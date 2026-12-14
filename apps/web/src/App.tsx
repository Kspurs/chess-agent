import { useEffect, useState } from "react";
import { Accounts, type Connections } from "./Accounts.js";
import { GameWorkspace } from "./GameWorkspace.js";
import { Meetups } from "./Meetups.js";
import { Community } from "./Community.js";
import { Coach, News, Openings, PuzzleWorkspace } from "./Learning.js";
import { requestJson } from "./index.js";
import "./styles.css";

const features = [
  ["news", "News"],
  ["discover", "发现社区"],
  ["puzzles", "Puzzles"],
  ["play", "Play"],
  ["meetups", "线下约棋"],
  ["review", "Review"],
  ["openings", "Openings"],
  ["coach", "Coach"],
  ["accounts", "Accounts"]
] as const;
type Feature = typeof features[number][0];

function currentFeature(): Feature {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("discover/")) return "discover";
  return features.find(([id]) => id === hash)?.[0] ?? "news";
}

export function App() {
  const [feature, setFeature] = useState<Feature>(currentFeature);
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState<Connections>({ lichessConnected: false });
  const [error, setError] = useState("");
  useEffect(() => {
    document.querySelector(".feature-nav [aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [feature]);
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
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "Local sign-in failed");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void signIn(controller.signal);
    return () => controller.abort();
  }, []);

  return <main className="shell">
    <header className="topbar">
      <div><span className="mark" aria-hidden="true">♞</span><strong>Chess Agent</strong></div>
      <div className="account">
        {connection.lichessConnected && <span className="connection">{connection.username ?? "Lichess connected"}</span>}
        <a className="accounts-entry" href="#accounts" aria-current={feature === "accounts" ? "page" : undefined}>Accounts</a>
        {!ready && error && <button onClick={() => void signIn()}>Retry sign-in</button>}
      </div>
    </header>
    <nav className="feature-nav" aria-label="Features">
      {features.filter(([id]) => id !== "accounts").map(([id, label]) =>
        <a key={id} href={`#${id}`} aria-current={id === feature ? "page" : undefined}>{label}</a>)}
    </nav>
    {error && <div className="error" role="alert">{error}</div>}
    {feature === "news" && <News />}
    {feature === "discover" && <Community ready={ready} />}
    {feature === "meetups" && <Meetups ready={ready} />}
    {feature === "openings" && <Openings />}
    {feature === "accounts" && <Accounts connections={connection} ready={ready} onChange={setConnection} />}
    <div hidden={feature !== "puzzles"}><PuzzleWorkspace ready={ready} /></div>
    <div hidden={feature !== "play" && feature !== "review"}>
      <GameWorkspace key={connection.username ?? String(connection.lichessConnected)}
        connected={connection.lichessConnected} ready={ready} playing={feature === "play"} reviewing={feature === "review"} />
    </div>
    <div className="feature-page" hidden={feature !== "coach"}><Coach ready={ready} /></div>
  </main>;
}
