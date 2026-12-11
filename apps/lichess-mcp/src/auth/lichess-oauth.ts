import { createHash, randomBytes } from "node:crypto";
import type { RequestContext } from "../context/request-context.js";
import type { LichessCredentialRepository, OAuthStateStore } from "../storage/ports.js";
import type { TokenVault } from "../security/token-vault.js";
import type { LichessRateLimiter } from "../lichess/rate-limiter.js";
import { parseRetryAfter } from "../lichess/retry-after.js";

export interface LichessOAuthCoordinatorOptions {
  readonly clientId: string;
  readonly redirectUri: URL;
  readonly baseUrl: URL;
  readonly stateStore: OAuthStateStore;
  readonly credentials: LichessCredentialRepository;
  readonly tokenVault: TokenVault;
  readonly rateLimiter: LichessRateLimiter;
  readonly scopes: readonly string[];
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly stateTtlMs?: number;
  readonly requestTimeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export class LichessOAuthCoordinator {
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #stateTtlMs: number;
  readonly #requestTimeoutMs: number;
  readonly #maxResponseBytes: number;

  constructor(private readonly options: LichessOAuthCoordinatorOptions) {
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#stateTtlMs = options.stateTtlMs ?? 10 * 60_000;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.#maxResponseBytes = options.maxResponseBytes ?? 2_000_000;
  }

  async start(context: RequestContext, redirectAfterConnect = "/"): Promise<URL> {
    const safeRedirect = validateRedirectPath(redirectAfterConnect);
    const state = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const stateHash = hashState(state);
    const now = this.#now();
    await this.options.stateStore.deleteExpired(now);
    await this.options.stateStore.put({
      stateHash,
      userId: context.principal.userId,
      encryptedCodeVerifier: await this.options.tokenVault.encrypt(codeVerifier, {
        userId: context.principal.userId
      }),
      requestedScopes: this.options.scopes,
      redirectAfterConnect: safeRedirect,
      expiresAt: new Date(now.getTime() + this.#stateTtlMs)
    });
    const url = new URL("/oauth", this.options.baseUrl);
    const parameters = new URLSearchParams({
      response_type: "code",
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri.href,
      code_challenge_method: "S256",
      code_challenge: codeChallenge,
      state
    });
    if (this.options.scopes.length > 0) parameters.set("scope", this.options.scopes.join(" "));
    url.search = parameters.toString();
    return url;
  }

  async complete(code: string, state: string): Promise<LichessOAuthCompletion> {
    if (!/^[A-Za-z0-9_]{8,4096}$/u.test(code) || !/^[A-Za-z0-9_-]{32,256}$/u.test(state)) {
      throw new LichessOAuthError("invalid_request", "OAuth code or state has an invalid format");
    }
    const record = await this.options.stateStore.consume(hashState(state), this.#now());
    if (record === undefined) throw new LichessOAuthError("invalid_state", "OAuth state is invalid, expired, or already used");
    const verifier = await this.options.tokenVault.decrypt(record.encryptedCodeVerifier, { userId: record.userId });
    const tokenResponse = await this.#request(new URL("/api/token", this.options.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: this.options.redirectUri.href,
        client_id: this.options.clientId
      })
    });
    if (!tokenResponse.ok) throw new LichessOAuthError("token_exchange_failed", "Lichess rejected the authorization code");
    const tokenBody = await parseJsonObject(tokenResponse, this.#maxResponseBytes);
    const accessToken = tokenBody.access_token;
    if (typeof accessToken !== "string" || accessToken.length < 8 || accessToken.length > 4_096) {
      throw new LichessOAuthError("invalid_token_response", "Lichess returned an invalid access token response");
    }
    const accountResponse = await this.#request(new URL("/api/account", this.options.baseUrl), {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" }
    });
    if (!accountResponse.ok) throw new LichessOAuthError("account_lookup_failed", "Could not read the connected Lichess account");
    const account = await parseJsonObject(accountResponse, this.#maxResponseBytes);
    const lichessUserId = typeof account.id === "string" ? account.id : undefined;
    const username = typeof account.username === "string" ? account.username : undefined;
    if (lichessUserId === undefined || username === undefined) {
      throw new LichessOAuthError("invalid_account_response", "Lichess returned an invalid account profile");
    }
    const responseScopes = typeof tokenBody.scope === "string"
      ? tokenBody.scope.split(/\s+/u).filter(Boolean)
      : [...record.requestedScopes];
    await this.options.credentials.upsert(record.userId, {
      lichessUserId,
      username,
      encryptedAccessToken: await this.options.tokenVault.encrypt(accessToken, { userId: record.userId }),
      grantedScopes: responseScopes,
      connectedAt: this.#now()
    });
    return { userId: record.userId, lichessUserId, username, redirectAfterConnect: record.redirectAfterConnect };
  }

  async #request(url: URL, init: RequestInit): Promise<Response> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await this.options.rateLimiter.schedule(async () => {
        const timeout = AbortSignal.timeout(this.#requestTimeoutMs);
        const signal = init.signal == null ? timeout : AbortSignal.any([init.signal, timeout]);
        try {
          return await this.#fetch(url, { ...init, signal });
        } catch (error) {
          const message = signal.aborted
            ? "Lichess OAuth request timed out"
            : "Lichess OAuth is temporarily unavailable";
          throw new LichessOAuthError(
            signal.aborted ? "request_timeout" : "upstream_unavailable",
            message,
            { cause: error }
          );
        }
      });
      if (response.status !== 429) return response;
      this.options.rateLimiter.pauseAfterRateLimit(parseRetryAfter(response.headers.get("retry-after"), this.#now()));
      if (attempt === 0) {
        await response.body?.cancel();
        continue;
      }
      return response;
    }
    throw new LichessOAuthError("rate_limited", "Lichess OAuth is temporarily rate limited");
  }
}

export interface LichessOAuthCompletion {
  readonly userId: string;
  readonly lichessUserId: string;
  readonly username: string;
  readonly redirectAfterConnect: string;
}

export class LichessOAuthError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LichessOAuthError";
  }
}

function hashState(state: string): string {
  return createHash("sha256").update(state).digest("base64url");
}

function validateRedirectPath(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.includes("\0")) {
    throw new LichessOAuthError("invalid_redirect", "The post-connect redirect must be a local absolute path");
  }
  return value;
}

async function parseJsonObject(response: Response, maxBytes: number): Promise<Record<string, unknown>> {
  const text = await readTextBounded(response, maxBytes);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new LichessOAuthError("invalid_json", "Lichess returned an invalid JSON response", { cause: error });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new LichessOAuthError("invalid_json", "Lichess returned an invalid JSON response");
  }
  return value as Record<string, unknown>;
}

async function readTextBounded(response: Response, maxBytes: number): Promise<string> {
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new LichessOAuthError("response_too_large", "Lichess OAuth response exceeded the size limit");
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new LichessOAuthError("response_too_large", "Lichess OAuth response exceeded the size limit");
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}
