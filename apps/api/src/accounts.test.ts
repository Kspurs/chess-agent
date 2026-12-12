import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EncryptedLichessCredentialStore } from "@chess-agent/platform-adapter";
import { BrowserSessions } from "./browser-session.js";
import { ChessComLinks } from "./chesscom.js";
import { FileStateStore } from "./file-store.js";
import { createApi } from "./index.js";
import { LichessOAuthCoordinator } from "./oauth.js";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "chess-accounts-"));
  const path = join(directory, "state.json");
  const store = new FileStateStore(path);
  const key = Buffer.alloc(32, 4);
  const browserSessions = new BrowserSessions(key, true);
  const credentials = new EncryptedLichessCredentialStore(store, key);
  const lichessFetch = vi.fn<typeof fetch>(async (url, request) => {
    if (request?.method === "DELETE") return new Response(null, { status: 204 });
    return String(url).endsWith("/api/token") ? Response.json({ access_token: "external-secret" }) : Response.json({ username: "Alice" });
  });
  const chessComFetch = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/alice") ? Response.json({ username: "Alice" }) : new Response(null, { status: 404 })
  );
  const onLichessAccountChanged = vi.fn();
  const app = createApi({
    browserSessions,
    authenticate: { authenticate: async (authorization) => browserSessions.verify(authorization?.slice(7)) },
    agent: { run: async () => { throw new Error("Coach unused"); } },
    lichessOAuth: new LichessOAuthCoordinator({
      clientId: "chess-agent", redirectUri: "https://app.test/v1/oauth/lichess/callback", credentials, fetch: lichessFetch
    }),
    chessComLinks: new ChessComLinks(store, chessComFetch),
    connectionStatus: async (user) => {
      const credential = await credentials.get(user);
      return credential ? { lichessConnected: true, username: credential.username } : { lichessConnected: false };
    },
    onLichessAccountChanged
  });

  async function browser(cookie?: string) {
    const response = await app.inject({
      method: "POST", url: "/v1/session", payload: {}, ...(cookie === undefined ? {} : { headers: { cookie } })
    });
    const header = response.headers["set-cookie"];
    expect(header).toContain("HttpOnly; SameSite=Lax; Path=/");
    expect(header).toContain("; Secure");
    return { cookie: String(header).split(";", 1)[0] ?? "" };
  }

  return { app, path, browser, lichessFetch, chessComFetch, onLichessAccountChanged, close: async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  } };
}

describe("connected accounts", () => {
  it("binds an OAuth callback to its browser, consumes state and revokes on disconnect", async () => {
    const { app, path, browser, lichessFetch, onLichessAccountChanged, close } = await fixture();
    try {
      const alice = await browser();
      const bob = await browser();
      const begin = await app.inject({ method: "POST", url: "/v1/oauth/lichess/start", headers: alice, payload: {} });
      const url = new URL(begin.json().authorizationUrl);
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      const state = url.searchParams.get("state");
      const callback = `/v1/oauth/lichess/callback?code=verified&state=${state}`;
      const rejected = await app.inject({ url: callback, headers: bob });
      expect(rejected.headers.location).toBe("/?lichess=failed#accounts");
      expect(lichessFetch).not.toHaveBeenCalled();

      const success = await app.inject({ url: callback, headers: alice });
      expect(success.headers.location).toBe("/?lichess=connected#accounts");
      expect(success.headers["referrer-policy"]).toBe("no-referrer");
      const refreshed = await browser(alice.cookie);
      expect((await app.inject({ url: "/v1/connection", headers: refreshed })).json()).toEqual({ lichessConnected: true, username: "Alice" });
      expect((await app.inject({ url: "/v1/connection", headers: bob })).json()).toEqual({ lichessConnected: false });
      expect((await app.inject({ url: callback, headers: alice })).headers.location).toBe("/?lichess=failed#accounts");
      expect(await readFile(path, "utf8")).not.toContain("external-secret");

      const disconnected = await app.inject({ method: "POST", url: "/v1/accounts/lichess/disconnect", headers: alice, payload: {} });
      expect(disconnected.json()).toEqual({ revoked: true });
      expect(lichessFetch).toHaveBeenLastCalledWith(new URL("https://lichess.org/api/token"), expect.objectContaining({ method: "DELETE" }));
      expect((await app.inject({ url: "/v1/connection", headers: alice })).json()).toEqual({ lichessConnected: false });
      expect(onLichessAccountChanged).toHaveBeenCalledTimes(2);
    } finally { await close(); }
  });

  it("handles a declined authorization without passing provider messages through", async () => {
    const { app, browser, lichessFetch, close } = await fixture();
    try {
      const headers = await browser();
      const begin = await app.inject({ method: "POST", url: "/v1/oauth/lichess/start", headers, payload: {} });
      const state = new URL(begin.json().authorizationUrl).searchParams.get("state");
      const denied = await app.inject({ url: `/v1/oauth/lichess/callback?state=${state}&error=access_denied`, headers });
      expect(denied.headers.location).toBe("/?lichess=cancelled#accounts");
      expect((await app.inject({ url: `/v1/oauth/lichess/callback?state=${state}&code=retry`, headers })).headers.location).toBe("/?lichess=failed#accounts");
      expect(lichessFetch).not.toHaveBeenCalled();
    } finally { await close(); }
  });

  it("persists a verified public profile lookup for one browser and preserves it on invalid replacements", async () => {
    const { app, path, browser, chessComFetch, close } = await fixture();
    try {
      const headers = await browser();
      const linked = await app.inject({ method: "POST", url: "/v1/accounts/chesscom", headers, payload: { username: " Alice " } });
      const profile = { username: "Alice", profileUrl: "https://www.chess.com/member/Alice" };
      expect(linked.json()).toEqual(profile);
      expect(chessComFetch).toHaveBeenCalledWith("https://api.chess.com/pub/player/alice", expect.anything());
      for (const [username, statusCode] of [["https://bad.test", 400], ["unknown", 404]] as const) {
        const response = await app.inject({ method: "POST", url: "/v1/accounts/chesscom", headers, payload: { username } });
        expect(response.statusCode).toBe(statusCode);
      }
      const identity = await app.inject({ url: "/v1/connection", headers });
      expect(identity.json()).toEqual({ lichessConnected: false, chessCom: profile });
      expect(Object.values(JSON.parse(await readFile(path, "utf8")).chessComProfiles)).toEqual([profile]);
      expect((await app.inject({ url: "/v1/connection", headers: await browser() })).json()).toEqual({ lichessConnected: false });
      await app.inject({ method: "POST", url: "/v1/accounts/chesscom/disconnect", headers, payload: {} });
      expect((await app.inject({ url: "/v1/connection", headers })).json()).toEqual({ lichessConnected: false });
    } finally { await close(); }
  });
});
