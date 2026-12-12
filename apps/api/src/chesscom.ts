import type { UserId } from "@chess-agent/shared-types";
import { ApiHttpError } from "./http.js";

export interface ChessComProfile {
  readonly username: string;
  readonly profileUrl: string;
}

export interface ChessComProfileStore {
  getChessComProfile(userId: UserId): Promise<ChessComProfile | undefined>;
  setChessComProfile(userId: UserId, profile: ChessComProfile | undefined): Promise<void>;
}

export class ChessComLinks {
  constructor(private readonly store: ChessComProfileStore, private readonly fetcher: typeof fetch = fetch) {}

  get(userId: UserId): Promise<ChessComProfile | undefined> {
    return this.store.getChessComProfile(userId);
  }

  async link(userId: UserId, input: string): Promise<ChessComProfile> {
    const username = input.trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,64}$/u.test(username)) {
      throw new ApiHttpError(400, "BAD_REQUEST", "Enter a Chess.com username.");
    }
    const existing = await this.get(userId);
    if (existing?.username.toLowerCase() === username) return existing;
    const profile = await this.#lookup(username);
    await this.store.setChessComProfile(userId, profile);
    return profile;
  }

  unlink(userId: UserId): Promise<void> {
    return this.store.setChessComProfile(userId, undefined);
  }

  async #lookup(username: string): Promise<ChessComProfile> {
    try {
      const response = await this.fetcher(`https://api.chess.com/pub/player/${encodeURIComponent(username)}`, {
        headers: { accept: "application/json", "user-agent": "Chess Agent (public player profile lookup)" },
        signal: AbortSignal.timeout(8000),
        redirect: "error"
      });
      if (response.status === 404 || response.status === 410) {
        throw new ApiHttpError(404, "NOT_FOUND", "Chess.com player was not found.");
      }
      if (!response.ok) throw new Error("Chess.com request failed");
      const value: unknown = await response.json();
      const canonical = typeof value === "object" && value !== null && "username" in value ? value.username : undefined;
      if (typeof canonical !== "string" || canonical.toLowerCase() !== username) throw new Error("Chess.com returned an unexpected profile");
      return { username: canonical, profileUrl: `https://www.chess.com/member/${encodeURIComponent(canonical)}` };
    } catch (error) {
      if (error instanceof ApiHttpError) throw error;
      throw new ApiHttpError(503, "PROVIDER_UNAVAILABLE", "Chess.com is temporarily unavailable. Try again.");
    }
  }
}
