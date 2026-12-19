import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { requestJson } from "./index.js";

export interface Connections {
  readonly lichessConnected: boolean;
  readonly username?: string;
  readonly chessCom?: { readonly username: string; readonly profileUrl: string };
}

const outcomes: Record<string, string> = {
  connected: "已连接 Lichess 账号。",
  cancelled: "已取消 Lichess 授权。",
  failed: "授权失败或已过期，请重试。",
  "session-expired": "会话已过期，请在此浏览器内重新授权。"
};

export function Accounts({ connections, ready, onChange }: {
  readonly connections: Connections;
  readonly ready: boolean;
  readonly onChange: (value: Connections) => void;
}) {
  const [state, setState] = useState(() => {
    const result = new URLSearchParams(window.location.search).get("lichess");
    return { message: result === null ? "" : outcomes[result] ?? "", error: result === "failed" || result === "session-expired" };
  });
  const [busy, setBusy] = useState(false);
  const [username, setUsername] = useState("");
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("lichess")) {
      url.searchParams.delete("lichess");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  async function run(action: () => Promise<string>) {
    if (busy || !ready) return;
    setBusy(true);
    setState({ message: "", error: false });
    try {
      const message = await action();
      if (message) setState({ message, error: false });
    } catch (reason) {
      setState({ message: reason instanceof Error ? reason.message : "更新失败，请重试。", error: true });
    } finally {
      setBusy(false);
    }
  }

  function linkChessCom(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const chessCom = await requestJson<NonNullable<Connections["chessCom"]>>("/v1/accounts/chesscom", { username });
      onChange({ ...connections, chessCom });
      setUsername("");
      return "已关联 Chess.com 资料。";
    });
  }

  return <section className="feature-page accounts-page">
    <h1>账号连接</h1>
    {state.message && <p className={state.error ? "error" : "feature-status"} role={state.error ? "alert" : "status"}>{state.message}</p>}
    <div className="account-grid">
      <section className="account-card">
        <h2>Lichess</h2>
        {connections.lichessConnected && <p className="account-username">
          <a href={`https://lichess.org/@/${encodeURIComponent(connections.username ?? "")}`} target="_blank" rel="noreferrer">{connections.username ?? "已连接"}</a>
        </p>}
        <p>授权后可以在线对弈，查看最近的棋局并使用 Stockfish 复盘。</p>
        <div className="card-actions">
          <button className="primary" disabled={!ready || busy} onClick={() => void run(async () => {
            const { authorizationUrl } = await requestJson<{ authorizationUrl: string }>("/v1/oauth/lichess/start", {});
            window.location.assign(authorizationUrl);
            return "";
          })}>{connections.lichessConnected ? "重新授权" : "连接 Lichess"}</button>
          {connections.lichessConnected && <button disabled={!ready || busy} onClick={() => void run(async () => {
            const { revoked } = await requestJson<{ revoked: boolean }>("/v1/accounts/lichess/disconnect", {});
            const { chessCom } = connections;
            onChange({ lichessConnected: false, ...(chessCom === undefined ? {} : { chessCom }) });
            return revoked ? "已断开 Lichess。" : "本地连接已断开，请在 Lichess 设置中撤销授权。";
          })}>断开连接</button>}
        </div>
      </section>

      <section className="account-card">
        <h2>Chess.com</h2>
        {connections.chessCom && <p className="account-username">
          <a href={connections.chessCom.profileUrl} target="_blank" rel="noreferrer">{connections.chessCom.username}</a>
        </p>}
        <p>关联公开资料后，可查看主页和<a href="#strength">分析棋力</a>。在线对弈和单局复盘需要连接 Lichess。</p>
        <form className="feature-form" onSubmit={linkChessCom}>
          <label>Chess.com 用户名<input value={username} maxLength={64} autoComplete="off" required
            onChange={(event) => setUsername(event.target.value)} /></label>
          <button disabled={!ready || busy || !username.trim()} type="submit">{connections.chessCom ? "切换账号" : "关联资料"}</button>
        </form>
        {connections.chessCom && <div className="card-actions">
          <button disabled={!ready || busy} onClick={() => void run(async () => {
            await requestJson("/v1/accounts/chesscom/disconnect", {});
            const { lichessConnected, username: lichessUsername } = connections;
            onChange({ lichessConnected, ...(lichessUsername === undefined ? {} : { username: lichessUsername }) });
            return "已解除关联。";
          })}>解除关联</button>
        </div>}
      </section>
    </div>
  </section>;
}
