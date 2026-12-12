import {
  createPkceAuthorization,
  exchangeLichessAuthorizationCode,
  type LichessCredential,
  type LichessCredentialStore
} from "@chess-agent/platform-adapter";
import type { UserId } from "@chess-agent/shared-types";

interface PendingAuthorization {
  readonly state: string;
  readonly verifier: string;
  readonly expiresAt: number;
  used: boolean;
  readonly redirectUri: string;
}

interface MiniAttempt {
  readonly userId: UserId;
  readonly authorization: PendingAuthorization;
  status: "waiting" | "exchanging" | "ready" | "failed";
  credential?: LichessCredential;
}

export interface LichessOAuthOptions {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly credentials: LichessCredentialStore;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
  readonly now?: () => Date;
}

export class LichessOAuthCoordinator {
  readonly #pending = new Map<UserId, PendingAuthorization>();
  readonly #mini = new Map<string, MiniAttempt>();
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #baseUrl: string;

  constructor(private readonly options: LichessOAuthOptions) {
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#baseUrl = options.baseUrl ?? "https://lichess.org";
  }

  start(userId: UserId): string {
    const now = this.#now().getTime();
    for (const [owner, pending] of this.#pending) {
      if (pending.expiresAt <= now) this.#pending.delete(owner);
    }
    const { authorization, authorizationUrl } = this.#begin(this.options.redirectUri);
    this.#pending.set(userId, authorization);
    return authorizationUrl;
  }

  startMini(userId: UserId) {
    for (const [state, attempt] of this.#mini) {
      if (attempt.userId === userId || attempt.authorization.expiresAt <= this.#now().getTime()) this.#dropMini(state);
    }
    const redirectUri = new URL("./miniprogram", this.options.redirectUri).href;
    const { authorization, authorizationUrl } = this.#begin(redirectUri);
    this.#mini.set(authorization.state, { userId, authorization, status: "waiting" });
    setTimeout(() => this.#dropMini(authorization.state), 10 * 60_000).unref();
    return { attemptId: authorization.state, authorizationUrl };
  }

  miniStatus(userId: UserId, state: string) {
    const attempt = this.#getMini(state);
    if (attempt?.userId !== userId) return { status: "expired" as const };
    return {
      status: attempt.status,
      ...(attempt.credential === undefined ? {} : { username: attempt.credential.username })
    };
  }

  async completeMini(code: string | undefined, state: string): Promise<boolean> {
    const attempt = this.#getMini(state);
    if (attempt === undefined || attempt.status !== "waiting") return false;
    attempt.status = "exchanging";
    if (code === undefined) {
      attempt.status = "failed";
      return false;
    }
    try {
      const credential = await this.#readCredential(code, attempt.authorization);
      if (this.#getMini(state) !== attempt) {
        await this.#revoke(credential.accessToken);
        return false;
      }
      attempt.credential = credential;
      attempt.status = "ready";
      return true;
    } catch {
      attempt.status = "failed";
      return false;
    }
  }

  async confirmMini(userId: UserId, state: string, username: string): Promise<void> {
    const attempt = this.#getMini(state);
    const credential = attempt?.credential;
    if (attempt?.userId !== userId || attempt.status !== "ready" || credential?.username !== username) {
      throw new OAuthError("请重新检查待绑定的 Lichess 账号");
    }
    attempt.status = "exchanging";
    try {
      await this.#saveCredential(userId, credential, () => {
        if (this.#getMini(state) !== attempt) return false;
        delete attempt.credential;
        return true;
      });
    } catch (error) {
      if (this.#getMini(state) === attempt) {
        attempt.credential = credential;
        attempt.status = "ready";
      } else {
        await this.#revoke(credential.accessToken);
      }
      throw error;
    }
    this.#mini.delete(state);
  }

  #getMini(state: string) {
    const attempt = this.#mini.get(state);
    if (attempt !== undefined && attempt.authorization.expiresAt <= this.#now().getTime()) {
      this.#dropMini(state);
      return undefined;
    }
    return attempt;
  }

  #dropMini(state: string) {
    const attempt = this.#mini.get(state);
    this.#mini.delete(state);
    if (attempt?.credential !== undefined) void this.#revoke(attempt.credential.accessToken);
  }

  #begin(redirectUri: string) {
    const request = createPkceAuthorization({
      clientId: this.options.clientId, redirectUri, scopes: ["board:play", "challenge:read", "challenge:write"], baseUrl: this.#baseUrl
    });
    return {
      authorizationUrl: request.authorizationUrl,
      authorization: {
        state: request.state, verifier: request.codeVerifier, redirectUri,
        expiresAt: this.#now().getTime() + 10 * 60_000, used: false
      }
    };
  }

  cancel(userId: UserId, state: string): void {
    this.#consume(userId, state);
    this.#pending.delete(userId);
  }

  async complete(userId: UserId, code: string, state: string): Promise<void> {
    const pending = this.#consume(userId, state);
    let credential: LichessCredential | undefined;
    try {
      credential = await this.#readCredential(code, pending);
      await this.#saveCredential(userId, credential, () => this.#pending.get(userId) === pending);
      credential = undefined;
    } finally {
      if (this.#pending.get(userId) === pending) this.#pending.delete(userId);
      if (credential !== undefined) await this.#revoke(credential.accessToken);
    }
  }

  async #readCredential(code: string, pending: PendingAuthorization): Promise<LichessCredential> {
    const signal = AbortSignal.timeout(12_000);
    const { accessToken } = await exchangeLichessAuthorizationCode({
      clientId: this.options.clientId,
      redirectUri: pending.redirectUri,
      code,
      codeVerifier: pending.verifier,
      fetch: this.#fetch,
      baseUrl: this.#baseUrl,
      signal
    });
    try {
      const account = await this.#fetch(new URL("/api/account", this.#baseUrl), {
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        signal
      });
      if (!account.ok) throw new OAuthError("Could not read the connected Lichess account");
      const value: unknown = await account.json();
      const username = typeof value === "object" && value !== null && "username" in value ? value.username : undefined;
      if (typeof username !== "string" || !username.trim()) throw new OAuthError("Lichess returned an invalid account profile");
      return { username, accessToken };
    } catch (error) {
      await this.#revoke(accessToken);
      throw error;
    }
  }

  async #saveCredential(userId: UserId, credential: LichessCredential, isCurrent: () => boolean): Promise<void> {
    const previous = await this.options.credentials.get(userId);
    if (!isCurrent()) throw new OAuthError("OAuth attempt was cancelled or replaced");
    await this.options.credentials.set(userId, credential);
    if (previous !== undefined && previous.accessToken !== credential.accessToken) await this.#revoke(previous.accessToken);
  }

  async disconnect(userId: UserId): Promise<boolean> {
    this.#pending.delete(userId);
    for (const [state, attempt] of this.#mini) if (attempt.userId === userId) this.#dropMini(state);
    const existing = await this.options.credentials.get(userId);
    await this.options.credentials.delete(userId);
    return existing === undefined || this.#revoke(existing.accessToken);
  }

  #consume(userId: UserId, state: string): PendingAuthorization {
    const pending = this.#pending.get(userId);
    if (pending === undefined || pending.state !== state || pending.used || pending.expiresAt <= this.#now().getTime()) {
      throw new OAuthError("OAuth state is invalid or expired");
    }
    pending.used = true;
    return pending;
  }

  async #revoke(token: string): Promise<boolean> {
    try {
      const response = await this.#fetch(new URL("/api/token", this.#baseUrl), {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(4000)
      });
      return response.ok || response.status === 401 || response.status === 404;
    } catch {
      return false;
    }
  }
}

export class OAuthError extends Error {}
