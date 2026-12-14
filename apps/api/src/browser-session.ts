import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { UserId } from "@chess-agent/shared-types";

const lifetimeSeconds = 180 * 24 * 60 * 60;

export class BrowserSessions {
  constructor(
    private readonly secret: Uint8Array,
    readonly secure: boolean,
    private readonly now: () => number = Date.now
  ) {}

  issue(current?: string): string {
    const userId = this.verify(current) ?? `browser_${randomUUID()}` as UserId;
    const expires = Math.floor(this.now() / 1000) + lifetimeSeconds;
    const claims = `browser1.${userId}.${expires}`;
    return `${claims}.${this.#sign(claims).toString("base64url")}`;
  }

  verify(token: string | undefined): UserId | undefined {
    const match = /^browser1\.(browser_[0-9a-f-]{36})\.(\d{1,12})\.([\w-]{43})$/u.exec(token ?? "");
    if (!match || Number(match[2]) <= Math.floor(this.now() / 1000)) return undefined;
    const expected = this.#sign(`browser1.${match[1]}.${match[2]}`);
    const received = Buffer.from(match[3]!, "base64url");
    return received.length === expected.length && timingSafeEqual(expected, received) ? match[1] as UserId : undefined;
  }

  cookie(token: string, name = "chess_agent_session"): string {
    return `${name}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${lifetimeSeconds}${this.secure ? "; Secure" : ""}`;
  }

  #sign(claims: string): Buffer {
    return createHmac("sha256", this.secret).update(`chess-agent/browser-session:${claims}`).digest();
  }
}
