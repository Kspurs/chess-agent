import type { FastifyInstance } from "fastify";
import type { BrowserSessions } from "./browser-session.js";
import type { ChessComLinks } from "./chesscom.js";
import { ApiHttpError, browserSessionToken, requireRecord, requireString, requireUser, type Authenticator } from "./http.js";
import type { LichessOAuthCoordinator } from "./oauth.js";
import { OAuthError } from "./oauth.js";
import type { MiniProgramSessions } from "./miniprogram-session.js";
import type { UserId } from "@chess-agent/shared-types";

export interface AccountApiOptions {
  readonly authenticate: Authenticator;
  readonly browserSessions?: BrowserSessions;
  readonly miniProgramSessions?: MiniProgramSessions;
  readonly agentTimeoutMs?: number;
  readonly localSessionToken?: string;
  readonly connectionStatus?: (userId: UserId) => Promise<{ readonly lichessConnected: boolean; readonly username?: string }>;
  readonly lichessOAuth?: LichessOAuthCoordinator;
  readonly chessComLinks?: ChessComLinks;
  readonly onLichessAccountChanged?: (userId: UserId) => void;
}

export const socialCookie = "chess_social_session";

export function registerAccounts(app: FastifyInstance, options: AccountApiOptions): void {
  const mini = options.miniProgramSessions;
  if (mini !== undefined) {
    app.post("/v1/miniprogram/session", async (request, reply) => {
      const body = requireRecord(request.body);
      reply.header("cache-control", "no-store");
      const session = await mini.login(requireString(body.code, "code", 1, 256));
      return { ...session, agentTimeoutMs: options.agentTimeoutMs };
    });
  }
  app.post("/v1/local/session", async (_request, reply) => {
    if (options.localSessionToken === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Local login is not configured");
    reply.header("cache-control", "no-store").header("set-cookie", localCookie(options.localSessionToken, options.browserSessions?.secure));
    return { ready: true };
  });

  app.post("/v1/session", async (request, reply) => {
    requireRecord(request.body);
    const sessions = options.browserSessions;
    if (sessions === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Browser sessions are not configured");
    const current = browserSessionToken(request);
    // The local chess account may be shared, but posts and private invitations never are.
    const cookie = options.localSessionToken === undefined
      ? sessions.cookie(sessions.issue(current))
      : [localCookie(options.localSessionToken, sessions.secure),
          sessions.cookie(sessions.issue(browserSessionToken(request, socialCookie)), socialCookie)];
    reply.header("cache-control", "no-store").header("set-cookie", cookie);
    return { ready: true };
  });

  app.get("/v1/connection", async (request, reply) => {
    const userId = await requireUser(request, options.authenticate);
    const [lichess, chessCom] = await Promise.all([
      options.connectionStatus?.(userId),
      options.chessComLinks?.get(userId)
    ]);
    reply.header("cache-control", "no-store");
    return { ...(lichess ?? { lichessConnected: false }), ...(chessCom === undefined ? {} : { chessCom }) };
  });

  const oauth = options.lichessOAuth;
  if (oauth !== undefined) {
    if (mini !== undefined) {
      app.post("/v1/miniprogram/lichess/start", async (request, reply) => {
        const userId = miniUser(request.headers.authorization, mini);
        reply.header("cache-control", "no-store");
        return oauth.startMini(userId);
      });
      app.post("/v1/miniprogram/lichess/status", async (request, reply) => {
        const userId = miniUser(request.headers.authorization, mini);
        const { attemptId } = requireRecord(request.body);
        reply.header("cache-control", "no-store");
        return oauth.miniStatus(userId, requireString(attemptId, "attemptId", 1, 128));
      });
      app.post("/v1/miniprogram/lichess/confirm", async (request) => {
        const userId = miniUser(request.headers.authorization, mini);
        const { attemptId, username } = requireRecord(request.body);
        try {
          await oauth.confirmMini(userId, requireString(attemptId, "attemptId", 1, 128), requireString(username, "username", 1, 128));
        } catch (error) {
          if (error instanceof OAuthError) throw new ApiHttpError(409, "LINK_NOT_READY", error.message);
          throw error;
        }
        options.onLichessAccountChanged?.(userId);
        return { connected: true };
      });
      app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/v1/oauth/lichess/miniprogram", async (request, reply) => {
        const { state, code, error } = request.query;
        const result = typeof state === "string" && state.length <= 128 &&
          await oauth.completeMini(typeof code === "string" && code.length <= 1024 && error === undefined ? code : undefined, state);
        reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
        const message = result ? "授权成功。请返回小程序确认绑定的 Lichess 账号。" : "授权未完成。请返回小程序重试。";
        return reply.type("text/html; charset=utf-8").send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lichess 授权</title><main><h1>Lichess 授权</h1><p>${message}</p></main></html>`);
      });
    }
    app.post("/v1/oauth/lichess/start", async (request, reply) => {
      const userId = await requireUser(request, options.authenticate);
      requireRecord(request.body);
      reply.header("cache-control", "no-store");
      return { authorizationUrl: oauth.start(userId) };
    });

    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/v1/oauth/lichess/callback", async (request, reply) => {
      reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
      try {
        const userId = await requireUser(request, options.authenticate);
        const state = requireString(request.query.state, "state", 1, 128);
        if (request.query.error !== undefined) {
          oauth.cancel(userId, state);
          return reply.redirect(outcome(request.query.error === "access_denied" ? "cancelled" : "failed"));
        }
        const code = requireString(request.query.code, "code", 1, 1024);
        await oauth.complete(userId, code, state);
        options.onLichessAccountChanged?.(userId);
        return reply.redirect(outcome("connected"));
      } catch (error) {
        return reply.redirect(outcome(error instanceof ApiHttpError && error.status === 401 ? "session-expired" : "failed"));
      }
    });

    app.post("/v1/accounts/lichess/disconnect", async (request) => {
      const userId = await requireUser(request, options.authenticate);
      requireRecord(request.body);
      const revoked = await oauth.disconnect(userId);
      options.onLichessAccountChanged?.(userId);
      return { revoked };
    });
  }

  const chessCom = options.chessComLinks;
  if (chessCom !== undefined) {
    app.post("/v1/accounts/chesscom", async (request) => {
      const userId = await requireUser(request, options.authenticate);
      const body = requireRecord(request.body);
      return chessCom.link(userId, requireString(body.username, "username", 1, 64));
    });

    app.post("/v1/accounts/chesscom/disconnect", async (request) => {
      const userId = await requireUser(request, options.authenticate);
      requireRecord(request.body);
      await chessCom.unlink(userId);
      return { disconnected: true };
    });
  }
}

function miniUser(header: string | undefined, sessions: MiniProgramSessions): UserId {
  const userId = header?.startsWith("Bearer ") ? sessions.verify(header.slice(7)) : undefined;
  if (userId === undefined) throw new ApiHttpError(401, "UNAUTHENTICATED", "请在微信小程序登录");
  return userId;
}

function localCookie(token: string, secure = false): string {
  return `chess_agent_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/${secure ? "; Secure" : ""}`;
}

function outcome(status: "connected" | "cancelled" | "failed" | "session-expired"): string {
  return `/?lichess=${status}#accounts`;
}
