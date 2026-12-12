import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { requestJson } from "./index.js";

export interface Connections {
  readonly lichessConnected: boolean;
  readonly username?: string;
  readonly chessCom?: { readonly username: string; readonly profileUrl: string };
}

const outcomes: Record<string, string> = {
  connected: "Lichess account connected.",
  cancelled: "Lichess authorization was cancelled.",
  failed: "Lichess authorization failed or expired. Start again.",
  "session-expired": "The browser session expired during Lichess authorization. Start again from this browser."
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
      setState({ message: reason instanceof Error ? reason.message : "Account update failed. Try again.", error: true });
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
      return "Chess.com profile linked.";
    });
  }

  return <section className="feature-page accounts-page">
    <h1>Connected accounts</h1>
    {state.message && <p className={state.error ? "error" : "feature-status"} role={state.error ? "alert" : "status"}>{state.message}</p>}
    <div className="account-grid">
      <section className="account-card">
        <h2>Lichess</h2>
        {connections.lichessConnected && <p className="account-username">
          <a href={`https://lichess.org/@/${encodeURIComponent(connections.username ?? "")}`} target="_blank" rel="noreferrer">{connections.username ?? "Connected"}</a>
        </p>}
        <p>Authorize on Lichess to play games and review your Lichess match history.</p>
        <div className="card-actions">
          <button disabled={!ready || busy} onClick={() => void run(async () => {
            const { authorizationUrl } = await requestJson<{ authorizationUrl: string }>("/v1/oauth/lichess/start", {});
            window.location.assign(authorizationUrl);
            return "";
          })}>{connections.lichessConnected ? "Reauthorize Lichess" : "Authorize Lichess"}</button>
          {connections.lichessConnected && <button disabled={!ready || busy} onClick={() => void run(async () => {
            const { revoked } = await requestJson<{ revoked: boolean }>("/v1/accounts/lichess/disconnect", {});
            const { chessCom } = connections;
            onChange({ lichessConnected: false, ...(chessCom === undefined ? {} : { chessCom }) });
            return revoked ? "Lichess account disconnected." : "Lichess account disconnected here. You can revoke access in Lichess settings.";
          })}>Disconnect Lichess</button>}
        </div>
      </section>

      <section className="account-card">
        <h2>Chess.com</h2>
        {connections.chessCom && <p className="account-username">
          <a href={connections.chessCom.profileUrl} target="_blank" rel="noreferrer">{connections.chessCom.username}</a>
        </p>}
        <p>Link a username to view its public profile. This connection has public profile access only.</p>
        <form className="feature-form" onSubmit={linkChessCom}>
          <label>Chess.com username<input value={username} maxLength={64} autoComplete="off" required
            onChange={(event) => setUsername(event.target.value)} /></label>
          <button disabled={!ready || busy || !username.trim()} type="submit">{connections.chessCom ? "Change profile" : "Link profile"}</button>
        </form>
        {connections.chessCom && <div className="card-actions">
          <button disabled={!ready || busy} onClick={() => void run(async () => {
            await requestJson("/v1/accounts/chesscom/disconnect", {});
            const { lichessConnected, username: lichessUsername } = connections;
            onChange({ lichessConnected, ...(lichessUsername === undefined ? {} : { username: lichessUsername }) });
            return "Chess.com profile unlinked.";
          })}>Unlink Chess.com</button>
        </div>}
      </section>
    </div>
  </section>;
}
