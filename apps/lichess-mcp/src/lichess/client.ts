import type { RequestContext } from "../context/request-context.js";
import type { LichessCredentialRepository } from "../storage/ports.js";
import type { TokenVault } from "../security/token-vault.js";
import type { LichessRateLimiter } from "./rate-limiter.js";
import { parseRetryAfter } from "./retry-after.js";

export interface LichessClientDependencies {
  readonly baseUrl: URL;
  readonly explorerBaseUrl: URL;
  readonly credentials: LichessCredentialRepository;
  readonly tokenVault: TokenVault;
  readonly rateLimiter: LichessRateLimiter;
  readonly fetch?: typeof fetch;
  readonly requestTimeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly now?: () => Date;
}

export class LichessClient {
  readonly #fetch: typeof fetch;
  readonly #requestTimeoutMs: number;
  readonly #maxResponseBytes: number;
  readonly #now: () => Date;

  constructor(private readonly dependencies: LichessClientDependencies) {
    this.#fetch = dependencies.fetch ?? fetch;
    this.#requestTimeoutMs = dependencies.requestTimeoutMs ?? 15_000;
    this.#maxResponseBytes = dependencies.maxResponseBytes ?? 2_000_000;
    this.#now = dependencies.now ?? (() => new Date());
  }

  async connectionStatus(context: RequestContext): Promise<ConnectionStatus> {
    const credential = await this.dependencies.credentials.findByUserId(context.principal.userId);
    return credential === undefined
      ? { connected: false }
      : { connected: true, username: credential.username, lichessUserId: credential.lichessUserId, scopes: credential.grantedScopes };
  }

  async getMyAccount(context: RequestContext): Promise<Record<string, unknown>> {
    return this.#json(context, this.dependencies.baseUrl, "/api/account", { auth: "required" });
  }

  async getUser(context: RequestContext, username: string): Promise<Record<string, unknown>> {
    validateUsername(username);
    return this.#json(context, this.dependencies.baseUrl, `/api/user/${encodeURIComponent(username)}`, { auth: "optional" });
  }

  async getGame(context: RequestContext, gameId: string): Promise<Record<string, unknown>> {
    validateGameId(gameId);
    return this.#json(context, this.dependencies.baseUrl, `/game/export/${encodeURIComponent(gameId)}`, {
      auth: "optional",
      query: { clocks: "true", "pgnInJson": "true", opening: "true" }
    });
  }

  async getMyRecentGames(context: RequestContext, limit: number): Promise<readonly Record<string, unknown>[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new TypeError("limit must be an integer from 1 to 50");
    const credential = await this.#credential(context);
    const text = await this.#requestText(
      context,
      this.dependencies.baseUrl,
      `/api/games/user/${encodeURIComponent(credential.username)}`,
      {
        auth: "required",
        accept: "application/x-ndjson",
        query: { max: String(limit), clocks: "true", evals: "false", opening: "true", pgnInJson: "true" }
      }
    );
    return parseNdjson(text);
  }

  async getDailyPuzzle(context: RequestContext): Promise<Record<string, unknown>> {
    return this.#json(context, this.dependencies.baseUrl, "/api/puzzle/daily", { auth: "optional" });
  }

  async getOpeningExplorer(context: RequestContext, fen: string, moves = 12): Promise<Record<string, unknown>> {
    validateFen(fen);
    if (!Number.isInteger(moves) || moves < 1 || moves > 30) throw new TypeError("moves must be an integer from 1 to 30");
    return this.#json(context, this.dependencies.explorerBaseUrl, "/lichess", {
      auth: "none",
      query: { fen, moves: String(moves), topGames: "0", recentGames: "0" }
    });
  }

  async #json(
    context: RequestContext,
    baseUrl: URL,
    path: string,
    options: RequestOptions
  ): Promise<Record<string, unknown>> {
    const text = await this.#requestText(context, baseUrl, path, { ...options, accept: "application/json" });
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new LichessApiError("INVALID_RESPONSE", "Lichess returned malformed JSON", 502, true);
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new LichessApiError("INVALID_RESPONSE", "Lichess returned an unexpected response", 502, true);
    }
    return value as Record<string, unknown>;
  }

  async #requestText(
    context: RequestContext,
    baseUrl: URL,
    path: string,
    options: RequestOptions
  ): Promise<string> {
    const url = new URL(path, baseUrl);
    if (url.origin !== baseUrl.origin) throw new Error("Refusing a Lichess request outside the configured origin");
    if (options.query !== undefined) url.search = new URLSearchParams(options.query).toString();
    const headers = new Headers({ accept: options.accept ?? "application/json" });
    if (options.auth !== "none") {
      const credential = await this.dependencies.credentials.findByUserId(context.principal.userId);
      if (credential === undefined && options.auth === "required") throw new LichessNotConnectedError();
      if (credential !== undefined) {
        const token = await this.dependencies.tokenVault.decrypt(credential.encryptedAccessToken, {
          userId: context.principal.userId
        });
        headers.set("authorization", `Bearer ${token}`);
      }
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await this.dependencies.rateLimiter.schedule(async () => {
        const timeout = AbortSignal.timeout(this.#requestTimeoutMs);
        const signal = AbortSignal.any([context.abortSignal, timeout]);
        try {
          return await this.#fetch(url, { method: "GET", headers, signal });
        } catch (error) {
          if (signal.aborted) throw new LichessApiError("TIMEOUT", "Lichess request timed out or was cancelled", 504, true);
          throw new LichessApiError(
            "UPSTREAM_UNAVAILABLE",
            error instanceof Error ? `Lichess request failed: ${error.message}` : "Lichess request failed",
            503,
            true
          );
        }
      });
      if (response.status === 429) {
        this.dependencies.rateLimiter.pauseAfterRateLimit(parseRetryAfter(response.headers.get("retry-after"), this.#now()));
        if (attempt === 0) {
          await response.body?.cancel();
          continue;
        }
      }
      const body = await readTextBounded(response, this.#maxResponseBytes);
      if (!response.ok) throw mapHttpError(response.status, body);
      return body;
    }
    throw new LichessApiError("RATE_LIMITED", "Lichess rate limit retry failed", 429, true);
  }

  async #credential(context: RequestContext) {
    const credential = await this.dependencies.credentials.findByUserId(context.principal.userId);
    if (credential === undefined) throw new LichessNotConnectedError();
    return credential;
  }
}

interface RequestOptions {
  readonly auth: "required" | "optional" | "none";
  readonly accept?: string;
  readonly query?: Record<string, string>;
}

export type ConnectionStatus =
  | { readonly connected: false }
  | {
      readonly connected: true;
      readonly username: string;
      readonly lichessUserId: string;
      readonly scopes: readonly string[];
    };

export class LichessNotConnectedError extends Error {
  constructor() {
    super("No Lichess account is connected for this user");
    this.name = "LichessNotConnectedError";
  }
}

export class LichessApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = "LichessApiError";
  }
}

function validateUsername(value: string): void {
  if (!/^[A-Za-z0-9_-]{1,30}$/u.test(value)) throw new TypeError("username has an invalid format");
}

function validateGameId(value: string): void {
  if (!/^[A-Za-z0-9]{8,12}$/u.test(value)) throw new TypeError("gameId has an invalid format");
}

function validateFen(value: string): void {
  if (value.length < 7 || value.length > 200 || value.includes("\n") || value.includes("\r")) {
    throw new TypeError("fen has an invalid format");
  }
}

function parseNdjson(value: string): Record<string, unknown>[] {
  return value.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new LichessApiError("INVALID_RESPONSE", "Lichess returned malformed NDJSON", 502, true);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new LichessApiError("INVALID_RESPONSE", "Lichess returned an invalid game record", 502, true);
    }
    return parsed as Record<string, unknown>;
  });
}

async function readTextBounded(response: Response, maxBytes: number): Promise<string> {
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new LichessApiError("RESPONSE_TOO_LARGE", "Lichess response exceeded the configured size limit", 502, false);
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
      throw new LichessApiError("RESPONSE_TOO_LARGE", "Lichess response exceeded the configured size limit", 502, false);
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

function mapHttpError(status: number, body: string): LichessApiError {
  const detail = safeUpstreamMessage(body);
  if (status === 401) return new LichessApiError("UNAUTHENTICATED", detail ?? "Lichess token is invalid or expired", status, false);
  if (status === 403) return new LichessApiError("FORBIDDEN", detail ?? "Lichess denied this request", status, false);
  if (status === 404) return new LichessApiError("NOT_FOUND", detail ?? "The requested Lichess resource was not found", status, false);
  if (status === 429) return new LichessApiError("RATE_LIMITED", "Lichess rate limit was reached", status, true);
  return new LichessApiError("UPSTREAM_ERROR", detail ?? `Lichess returned HTTP ${status}`, status, status >= 500);
}

function safeUpstreamMessage(body: string): string | undefined {
  if (body.length === 0 || body.length > 500) return undefined;
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value === "object" && value !== null && typeof (value as Record<string, unknown>).error === "string") {
      return String((value as Record<string, unknown>).error).slice(0, 300);
    }
  } catch {
    return undefined;
  }
  return undefined;
}
