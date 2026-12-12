import { createHmac, timingSafeEqual } from "node:crypto";
import type { UserId } from "@chess-agent/shared-types";
import { ApiHttpError } from "./http.js";

export class MiniProgramSessions {
  constructor(
    private readonly appId: string,
    private readonly appSecret: string,
    private readonly signingKey: Uint8Array,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now
  ) {}

  async login(code: string): Promise<{ token: string }> {
    const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
    url.search = new URLSearchParams({
      appid: this.appId, secret: this.appSecret, js_code: code, grant_type: "authorization_code"
    }).toString();
    // WeChat requires the app secret in the request URL. Never propagate upstream exceptions.
    let identity: unknown;
    try {
      const response = await this.fetcher(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error("WeChat login request failed");
      identity = await response.json();
    } catch {
      throw new ApiHttpError(503, "WECHAT_UNAVAILABLE", "微信登录暂时不可用，请重试");
    }
    const openid = typeof identity === "object" && identity !== null && "openid" in identity ? identity.openid : undefined;
    if (typeof openid !== "string" || !openid) {
      throw new ApiHttpError(401, "WECHAT_LOGIN_FAILED", "微信登录未成功，请重试");
    }
    const userId = `wx_${this.#sign("identity", openid).toString("hex")}`;
    const claims = `${userId}.${Math.floor(this.now() / 1000) + 7 * 24 * 3600}`;
    return { token: `${claims}.${this.#sign("session", claims).toString("base64url")}` };
  }

  verify(token: string | undefined): UserId | undefined {
    const match = /^(wx_[a-f0-9]{64})\.(\d{1,12})\.([\w-]{43})$/u.exec(token ?? "");
    if (!match || Number(match[2]) <= Math.floor(this.now() / 1000)) return undefined;
    const expected = this.#sign("session", `${match[1]}.${match[2]}`);
    const received = Buffer.from(match[3]!, "base64url");
    return received.length === expected.length && timingSafeEqual(expected, received) ? match[1] as UserId : undefined;
  }

  #sign(purpose: string, value: string): Buffer {
    return createHmac("sha256", this.signingKey).update(`chess-agent/wechat/${this.appId}/${purpose}:${value}`).digest();
  }
}
