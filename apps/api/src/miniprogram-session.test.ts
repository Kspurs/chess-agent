import { describe, expect, it, vi } from "vitest";
import { LichessOAuthCoordinator } from "./oauth.js";
import { MiniProgramSessions } from "./miniprogram-session.js";
import { createApi } from "./index.js";
import type { LichessCredential } from "@chess-agent/platform-adapter";
import type { UserId } from "@chess-agent/shared-types";

describe("WeChat account and Lichess linking", () => {
  it("completes PKCE in the browser and requires the initiating WeChat user to confirm", async () => {
    const credentials = new Map<UserId, LichessCredential>();
    const wechatFetch = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      return Response.json({ openid: url.searchParams.get("js_code") });
    });
    const lichessFetch = vi.fn<typeof fetch>(async (url) => String(url).endsWith("/api/token")
      ? Response.json({ access_token: "lichess-private-token" })
      : Response.json({ username: "VerifiedPlayer" }));
    const miniProgramSessions = new MiniProgramSessions("test-app", "server-secret", Buffer.alloc(32), wechatFetch);
    const app = createApi({
      miniProgramSessions,
      agentTimeoutMs: 210000,
      authenticate: { authenticate: async (header) => miniProgramSessions.verify(header?.slice(7)) },
      agent: { run: async () => { throw new Error("Agent unused"); } },
      lichessOAuth: new LichessOAuthCoordinator({
        clientId: "test", redirectUri: "https://chess.example/v1/oauth/lichess/callback", fetch: lichessFetch,
        credentials: {
          get: async (id) => credentials.get(id),
          set: async (id, credential) => { credentials.set(id, credential); },
          delete: async (id) => { credentials.delete(id); }
        }
      })
    });
    try {
      const login = async (code: string) => {
        const response = await app.inject({ method: "POST", url: "/v1/miniprogram/session", payload: { code } });
        expect(response.statusCode).toBe(200);
        expect(response.json().agentTimeoutMs).toBe(210000);
        expect(response.body).not.toContain("server-secret");
        return { authorization: `Bearer ${response.json().token}` };
      };
      const owner = await login("first");
      const other = await login("second");
      const started = await app.inject({ method: "POST", url: "/v1/miniprogram/lichess/start", headers: owner, payload: {} });
      const { attemptId, authorizationUrl } = started.json();
      const auth = new URL(authorizationUrl);
      const callback = new URL(auth.searchParams.get("redirect_uri")!);
      expect(callback.pathname).toBe("/v1/oauth/lichess/miniprogram");
      expect(auth.searchParams.get("state")).toBe(attemptId);
      expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
      const view = await app.inject({ url: `${callback.pathname}?state=${attemptId}&code=123` });
      expect(view.body).toContain("请返回小程序确认");
      expect(view.body).not.toContain("lichess-private-token");
      expect(credentials.size).toBe(0);

      const status = (headers: typeof owner) => app.inject({
        method: "POST", url: "/v1/miniprogram/lichess/status", headers, payload: { attemptId }
      });
      expect((await status(other)).json()).toEqual({ status: "expired" });
      expect((await status(owner)).json()).toEqual({ status: "ready", username: "VerifiedPlayer" });
      const confirm = (headers: typeof owner, username: string) => app.inject({
        method: "POST", url: "/v1/miniprogram/lichess/confirm", headers, payload: { attemptId, username }
      });
      expect((await confirm(other, "VerifiedPlayer")).statusCode).toBe(409);
      expect((await confirm(owner, "WrongName")).statusCode).toBe(409);
      expect((await confirm(owner, "VerifiedPlayer")).statusCode).toBe(200);
      expect(credentials.get(miniProgramSessions.verify(owner.authorization.slice(7))!)).toEqual({
        username: "VerifiedPlayer", accessToken: "lichess-private-token"
      });
      expect((await confirm(owner, "VerifiedPlayer")).statusCode).toBe(409);
    } finally { await app.close(); }
  });

  it("keeps the WeChat identity stable and rejects modified or expired tokens", async () => {
    let now = 0;
    const sessions = new MiniProgramSessions("test", "secret", Buffer.alloc(32), async () =>
      Response.json({ openid: "an-open-id" }), () => now);
    const initial = (await sessions.login("first")).token;
    const identity = sessions.verify(initial);
    expect(identity).toMatch(/^wx_/);
    expect(initial).not.toContain("an-open-id");
    expect(sessions.verify(initial.replace("wx_", "wx_1"))).toBeUndefined();
    now = 8 * 24 * 3600 * 1000;
    expect(sessions.verify(initial)).toBeUndefined();
    expect(sessions.verify((await sessions.login("refreshed")).token)).toBe(identity);
  });
});
