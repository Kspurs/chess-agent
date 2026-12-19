import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OllamaChatModel,
  OpenAICompatibleChatModel,
  OpenAIResponsesModel,
  type AgentModel
} from "@chess-agent/agent-runtime";
import { ChessRules, fenAfterPgnPly, parseUciMove, type Fen, type UciMove } from "@chess-agent/chess-domain";
import { EncryptedLichessCredentialStore, LichessPlatform } from "@chess-agent/platform-adapter";
import { StockfishAnalysisService, UciProcessWorker } from "@chess-agent/engine";
import { GameReviewService } from "@chess-agent/review";
import { InMemoryPuzzleRepository, PuzzleService, parseLichessPuzzleCsv, type PuzzleProvider, type PuzzleRecord } from "@chess-agent/puzzle";
import { FileRagCorpus, KeywordRagRetriever, type RagRetriever } from "@chess-agent/rag";
import type { PuzzleId, SessionId, UserId } from "@chess-agent/shared-types";
import {
  createApi,
  SessionEventStore,
  type Authenticator,
  type GameSyncService
} from "./index.js";
import { LichessOAuthCoordinator } from "./oauth.js";
import { modelReady, wechatReachable } from "./monitor/probes.js";
import { PostgresStore } from "./postgres-store.js";
import { redisClient, redisLimiter } from "./redis.js";
import { FileStateStore } from "./file-store.js";
import { ChessCoach } from "./coach.js";
import { BrowserSessions } from "./browser-session.js";
import { ChessComLinks } from "./chesscom.js";
import { MiniProgramSessions } from "./miniprogram-session.js";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly appToken: string;
  readonly appUserId: UserId;
  readonly localSessionEnabled: boolean;
  readonly agentFramework: "custom" | "langchain";
  readonly modelProvider: "ollama" | "openai" | "openai-compatible";
  readonly modelName: string;
  readonly modelBaseUrl: string;
  readonly modelApiKey?: string;
  readonly openAiApiKey?: string;
  readonly lichessClientId: string;
  readonly lichessRedirectUri: string;
  readonly credentialEncryptionKey: Uint8Array;
  readonly wechat?: { readonly appId: string; readonly appSecret: string };
  readonly stockfishPath: string;
  readonly dataDirectory: string;
  readonly postgresUrl?: string;
  readonly redisUrl?: string;
  readonly puzzleDataPath?: string;
  readonly puzzleSource: "local" | "lichess-api";
  readonly ragEnabled: boolean;
  readonly ragCorpusDirectories: readonly string[];
  readonly ragTopK: number;
  readonly agentTimeoutMs: number;
}

export function readServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const key = Buffer.from(required(env, "CREDENTIAL_ENCRYPTION_KEY_BASE64"), "base64");
  if (key.byteLength !== 32) throw new Error("CREDENTIAL_ENCRYPTION_KEY_BASE64 must decode to 32 bytes");
  const port = Number.parseInt(env.PORT ?? "3000", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT is invalid");
  const modelProvider = readModelProvider(env);
  if (env.STATE_BACKEND && !["file", "postgres"].includes(env.STATE_BACKEND)) {
    throw new Error("STATE_BACKEND must be file or postgres");
  }
  const agentFramework = readAgentFramework(env);
  const modelApiKey = env.MODEL_API_KEY;
  const openAiApiKey = env.OPENAI_API_KEY;
  const wechat = env.WECHAT_APP_ID && env.WECHAT_APP_SECRET
    ? { appId: env.WECHAT_APP_ID, appSecret: env.WECHAT_APP_SECRET } : undefined;
  if (modelProvider === "openai" && !openAiApiKey) throw new Error("OPENAI_API_KEY is required when MODEL_PROVIDER=openai");
  if (modelProvider === "openai-compatible" && !modelApiKey) {
    throw new Error("MODEL_API_KEY is required when MODEL_PROVIDER=openai-compatible");
  }
  if (agentFramework === "langchain" && modelProvider !== "ollama") {
    throw new Error("AGENT_FRAMEWORK=langchain currently requires MODEL_PROVIDER=ollama");
  }
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    appToken: required(env, "APP_TOKEN"),
    appUserId: required(env, "APP_USER_ID") as UserId,
    localSessionEnabled: env.LOCAL_SESSION_ENABLED === "true",
    agentFramework,
    modelProvider,
    modelName: env.MODEL_NAME ?? defaultModelName(modelProvider),
    modelBaseUrl: env.MODEL_BASE_URL ?? "http://127.0.0.1:11434",
    ...(modelApiKey === undefined ? {} : { modelApiKey }),
    ...(openAiApiKey === undefined ? {} : { openAiApiKey }),
    lichessClientId: required(env, "LICHESS_CLIENT_ID"),
    lichessRedirectUri: required(env, "LICHESS_REDIRECT_URI"),
    credentialEncryptionKey: key,
    ...(wechat === undefined ? {} : { wechat }),
    stockfishPath: required(env, "STOCKFISH_PATH"),
    ...(env.STATE_BACKEND === "postgres" ? { postgresUrl: required(env, "POSTGRES_URL") } : {}),
    ...(env.REDIS_RATE_LIMIT_ENABLED === "true" ? { redisUrl: required(env, "REDIS_URL") } : {}),
    dataDirectory: resolve(env.DATA_DIR ?? "./data"),
    ...(env.PUZZLE_DATA_PATH === undefined ? {} : { puzzleDataPath: resolve(env.PUZZLE_DATA_PATH) }),
    puzzleSource: readPuzzleSource(env),
    ragEnabled: env.RAG_ENABLED !== "false",
    ragCorpusDirectories: readRagCorpusDirectories(env),
    ragTopK: readPositiveInteger(env.RAG_TOP_K, 4, "RAG_TOP_K"),
    agentTimeoutMs: readPositiveInteger(env.AGENT_TIMEOUT_MS, defaultAgentTimeoutMs(modelProvider), "AGENT_TIMEOUT_MS")
  };
}

export async function createConfiguredApi(config: ServerConfig) {
  const legacy = new FileStateStore(resolve(config.dataDirectory, "state.json"));
  const database = config.postgresUrl ? new PostgresStore(config.postgresUrl) : undefined;
  await database?.initialize(legacy);
  const state = database ?? legacy;
  const redis = config.redisUrl ? redisClient(config.redisUrl) : undefined;
  const credentials = new EncryptedLichessCredentialStore(state, config.credentialEncryptionKey);
  const worker = await UciProcessWorker.create({ binary: config.stockfishPath, threads: 1, hashMb: 128 });
  const engine = new StockfishAnalysisService([worker], state);
  const puzzleRepository = new InMemoryPuzzleRepository();
  if (config.puzzleSource === "local") {
    if (config.puzzleDataPath === undefined) puzzleRepository.import(developmentPuzzles);
    else puzzleRepository.import(parseLichessPuzzleCsv(await readFile(config.puzzleDataPath, "utf8")));
  }
  const puzzleProvider = config.puzzleSource === "lichess-api"
    ? new LichessApiPuzzleProvider(credentials)
    : undefined;
  const puzzles = new PuzzleService(puzzleRepository, () => new Date(), state, puzzleProvider);
  await puzzles.initialize();
  const model: AgentModel = createAgentModel(config);
  const policy = await readFile(new URL("../../../prompts/coach.md", import.meta.url), "utf8");
  const retriever = config.ragEnabled ? await createRetriever(config) : undefined;
  const runner = new ChessCoach(config, model, policy, retriever, state);
  const platforms = new Map<UserId, LichessPlatform>();
  const reviewServices = new Map<UserId, GameReviewService>();
  const platformFor = (userId: UserId) => {
    const platform = platforms.get(userId) ?? new LichessPlatform({ credentials, userId });
    platforms.set(userId, platform);
    return platform;
  };
  const browserSessions = new BrowserSessions(config.credentialEncryptionKey, new URL(config.lichessRedirectUri).protocol === "https:");
  const miniProgramSessions = config.wechat === undefined ? undefined
    : new MiniProgramSessions(config.wechat.appId, config.wechat.appSecret, config.credentialEncryptionKey);
  const authenticator: Authenticator = {
    authenticate: async (authorization) => {
      if (authorization === `Bearer ${config.appToken}`) return config.appUserId;
      if (!authorization?.startsWith("Bearer ")) return undefined;
      const token = authorization.slice(7);
      return browserSessions.verify(token) ?? miniProgramSessions?.verify(token);
    }
  };
  const oauth = new LichessOAuthCoordinator({
    clientId: config.lichessClientId,
    redirectUri: config.lichessRedirectUri,
    credentials
  });
  const events = new SessionEventStore(await state.loadSessionEvents(), (event) => state.saveEvent(event));
  const gameSync = new LichessGameSyncService(credentials);
  const reviewsFor = (userId: UserId) => {
    const reviews = reviewServices.get(userId) ?? new GameReviewService(platformFor(userId), engine, {}, state);
    reviewServices.set(userId, reviews);
    return reviews;
  };
  for (const pending of await state.pendingReviewJobs()) reviewsFor(pending.owner).restoreJob(pending);
  const app = createApi({
    authenticate: authenticator,
    meetups: { store: state, key: config.credentialEncryptionKey },
    community: { store: state, key: config.credentialEncryptionKey },
    ...(redis ? { takeCoachRequest: redisLimiter(redis) } : {}),
    browserSessions,
    ...(miniProgramSessions === undefined ? {} : { miniProgramSessions }),
    chessComLinks: new ChessComLinks(state),
    agent: runner,
    agentTimeoutMs: config.agentTimeoutMs,
    lichessOAuth: oauth,
    onLichessAccountChanged: (userId) => gameSync.disconnectUser(userId),
    eventStore: events,
    gameSync,
    workflows: {
      platform: platformFor,
      reviews: reviewsFor,
      puzzles,
      hasOngoingGames: async (userId) => {
        if (await credentials.get(userId) === undefined) return false;
        return platformFor(userId).hasOngoingGames();
      }
    },
    strength: { analyze: (request) => engine.analyzeTransient(request) },
    positionAnalyzer: {
      analyze: async (fen) => {
        const { jobId } = await engine.submit({ fen, depth: 18, multiPv: 1 });
        for (;;) {
          const job = await engine.getJob(jobId);
          if (job.status === "succeeded" && job.result !== undefined) {
            const variation = job.result.variations[0];
            if (variation === undefined) throw new Error("Stockfish returned no principal variation");
            return {
              fen: job.result.fen,
              perspective: job.result.perspective,
              score: variation.score,
              ...(job.result.bestMove === undefined ? {} : { bestMove: job.result.bestMove }),
              bestLine: variation.moves,
              depth: job.result.depth
            };
          }
          if (job.status === "failed" || job.status === "cancelled") throw new Error("Stockfish position analysis failed");
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
    },
    puzzleMoves: {
      submitMove: (userId, puzzleId, move) => puzzles.submitMove(userId, puzzleId as PuzzleId, move)
    },
    ...(config.localSessionEnabled ? { localSessionToken: config.appToken } : {}),
    connectionStatus: async (userId) => {
      const credential = await credentials.get(userId);
      return credential === undefined ? { lichessConnected: false } : { lichessConnected: true, username: credential.username };
    },
    log: (message) => console.log(`${new Date().toISOString()} ${message}`),
    onInternalError: (error) => console.error("API request failed", error instanceof Error ? error.name : "unknown")
  });
  app.get("/internal/stockfish", async (_request, reply) => {
    const ready = await engine.checkHealth();
    return reply.code(ready ? 200 : 503).send({ ready });
  });
  app.get("/internal/model", async (_request, reply) => {
    const ready = await modelReady(config).catch(() => false);
    return reply.code(ready ? 200 : 503).send({ ready });
  });
  app.get("/internal/wechat", async (_request, reply) => {
    if (!config.wechat) return reply.code(204).send();
    const ready = await wechatReachable();
    return reply.code(ready ? 200 : 503).send({ ready });
  });
  app.addHook("onClose", async () => {
    redis?.disconnect();
    await database?.close();
    await worker.dispose();
  });
  return app;
}

class LichessGameSyncService implements GameSyncService {
  readonly #watchers = new Map<string, { readonly userId: UserId; readonly controller: AbortController }>();

  constructor(private readonly credentials: EncryptedLichessCredentialStore) {}

  watch(userId: UserId, sessionId: SessionId, gameId: string, events: SessionEventStore): void {
    const key = `${sessionId}:${gameId}`;
    if (this.#watchers.has(key)) return;
    const controller = new AbortController();
    const watcher = { userId, controller };
    this.#watchers.set(key, watcher);
    const platform = new LichessPlatform({ credentials: this.credentials, userId });
    void this.#run(platform, sessionId, gameId, events, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error("Lichess game synchronization failed", error);
      })
      .finally(() => {
        if (this.#watchers.get(key) === watcher) this.#watchers.delete(key);
      });
  }

  stop(sessionId: SessionId, gameId: string): void {
    const key = `${sessionId}:${gameId}`;
    this.#watchers.get(key)?.controller.abort();
    this.#watchers.delete(key);
  }

  disconnectUser(userId: UserId): void {
    for (const [key, watcher] of this.#watchers) {
      if (watcher.userId !== userId) continue;
      watcher.controller.abort();
      this.#watchers.delete(key);
    }
  }

  async close(): Promise<void> {
    for (const { controller } of this.#watchers.values()) controller.abort();
    this.#watchers.clear();
  }

  async #run(platform: LichessPlatform, sessionId: SessionId, gameId: string, events: SessionEventStore, signal: AbortSignal): Promise<void> {
    let retryMs = 1_000;
    while (!signal.aborted) {
      let completed = false;
      try {
        await platform.watchGame(gameId as never, (update) => {
          events.publish(sessionId, "board.position_changed", {
            gameId: update.gameId,
            fen: update.fen,
            ...(update.lastMove === undefined ? {} : { lastMove: update.lastMove }),
            moves: update.moves,
            status: update.status,
            ...(update.drawOffer === undefined ? {} : { drawOffer: update.drawOffer }),
            ...(update.status === "started" ? { legalMoves: new ChessRules(update.fen).legalMoves().map(({ uci }) => uci) } : {})
          });
          if (update.whiteMs !== undefined && update.blackMs !== undefined) {
            events.publish(sessionId, "game.clock_changed", {
              gameId: update.gameId,
              whiteMs: update.whiteMs,
              blackMs: update.blackMs,
              running: update.running ?? null
            });
          }
          if (update.status !== "started" && update.status !== "created") {
            completed = true;
            events.publish(sessionId, "game.completed", { gameId: update.gameId, result: update.result });
          }
        }, signal);
        if (completed || signal.aborted) return;
      } catch (error) {
        if (signal.aborted) return;
        console.error("Lichess stream disconnected; reconnecting", error);
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, retryMs);
        signal.addEventListener("abort", finish, { once: true });
      });
      retryMs = Math.min(retryMs * 2, 30_000);
    }
  }
}

interface PuzzleCredentialReader {
  get(userId: UserId): Promise<{ readonly accessToken: string } | undefined>;
}

export class LichessApiPuzzleProvider implements PuzzleProvider {
  constructor(
    private readonly credentials: PuzzleCredentialReader,
    private readonly baseUrl = "https://lichess.org",
    private readonly fetcher: typeof fetch = fetch
  ) {}

  async fetchPuzzle(options: { readonly requestedBy: UserId; readonly rating: number; readonly theme?: string }): Promise<PuzzleRecord | undefined> {
    const url = new URL("/api/puzzle/next", this.baseUrl);
    url.searchParams.set("difficulty", lichessDifficulty(options.rating));
    const angle = lichessPuzzleAngle(options.theme);
    if (angle !== undefined) url.searchParams.set("angle", angle);

    const anonymousHeaders = new Headers({ accept: "application/json" });
    const headers = new Headers(anonymousHeaders);
    const credential = await this.credentials.get(options.requestedBy).catch(() => undefined);
    if (credential !== undefined) headers.set("authorization", `Bearer ${credential.accessToken}`);

    let response = await this.fetcher(url, { headers });
    if (credential !== undefined && (response.status === 401 || response.status === 403)) {
      response = await this.fetcher(url, { headers: anonymousHeaders });
    }
    if (!response.ok) throw new LichessPuzzleProviderError(response.status);
    return lichessPuzzleRecord(await response.json());
  }
}

class LichessPuzzleProviderError extends Error {
  readonly code = "PROVIDER_UNAVAILABLE";
  readonly retryable = true;

  constructor(readonly status: number) {
    super(`Lichess puzzle API returned HTTP ${status}`);
    this.name = "LichessPuzzleProviderError";
  }
}

function lichessPuzzleRecord(value: unknown): PuzzleRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const game = typeof record.game === "object" && record.game !== null ? record.game as Record<string, unknown> : undefined;
  const puzzle = typeof record.puzzle === "object" && record.puzzle !== null ? record.puzzle as Record<string, unknown> : undefined;
  if (game === undefined || puzzle === undefined) return undefined;
  if (typeof puzzle.id !== "string" || typeof game.pgn !== "string" || typeof puzzle.initialPly !== "number") return undefined;
  if (typeof puzzle.rating !== "number" || !Number.isInteger(puzzle.rating) || !Array.isArray(puzzle.solution)) return undefined;
  const solution = puzzle.solution.map(parseUciMove);
  if (solution.length === 0) return undefined;
  const themes = Array.isArray(puzzle.themes)
    ? puzzle.themes.filter((theme): theme is string => typeof theme === "string")
    : [];
  return {
    id: puzzle.id as PuzzleId,
    initialFen: fenAfterPgnPly(game.pgn, puzzle.initialPly + 1),
    solution,
    rating: puzzle.rating,
    themes,
    source: typeof puzzle.gameUrl === "string" ? puzzle.gameUrl : `https://lichess.org/training/${puzzle.id}`,
    license: "Lichess API"
  };
}

function lichessDifficulty(rating: number): string {
  if (rating <= 900) return "easiest";
  if (rating <= 1_100) return "easier";
  if (rating >= 2_100) return "hardest";
  if (rating >= 1_700) return "harder";
  return "normal";
}

function lichessPuzzleAngle(theme: string | undefined): string | undefined {
  if (theme === undefined) return undefined;
  const normalized = theme.trim();
  if (/^(?:opening|middlegame|endgame|mateIn1|mateIn2|mateIn3|mateIn4|fork|pin|skewer|sacrifice|attraction|deflection|discoveredAttack)$/u.test(normalized)) {
    return normalized;
  }
  if (normalized === "mate") return "mateIn2";
  return undefined;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function readAgentFramework(env: NodeJS.ProcessEnv): ServerConfig["agentFramework"] {
  const raw = env.AGENT_FRAMEWORK ?? "custom";
  if (raw === "custom" || raw === "langchain") return raw;
  throw new Error("AGENT_FRAMEWORK must be either custom or langchain");
}

function readModelProvider(env: NodeJS.ProcessEnv): ServerConfig["modelProvider"] {
  const raw = env.MODEL_PROVIDER ?? "ollama";
  if (raw === "ollama" || raw === "openai" || raw === "openai-compatible") return raw;
  throw new Error("MODEL_PROVIDER must be one of: ollama, openai, openai-compatible");
}

function readPuzzleSource(env: NodeJS.ProcessEnv): ServerConfig["puzzleSource"] {
  const raw = env.PUZZLE_SOURCE ?? "lichess-api";
  if (raw === "local" || raw === "lichess-api") return raw;
  throw new Error("PUZZLE_SOURCE must be either local or lichess-api");
}

function defaultModelName(provider: ServerConfig["modelProvider"]): string {
  if (provider === "ollama") return "qwen3:4b";
  if (provider === "openai-compatible") return "deepseek-chat";
  return "gpt-5.4-mini";
}

function defaultAgentTimeoutMs(provider: ServerConfig["modelProvider"]): number {
  return provider === "ollama" ? 300_000 : 180_000;
}

function createAgentModel(config: ServerConfig): AgentModel {
  if (config.modelProvider === "ollama") {
    return new OllamaChatModel({ model: config.modelName, baseUrl: config.modelBaseUrl, contextLength: 8_192 });
  }
  if (config.modelProvider === "openai-compatible") {
    return new OpenAICompatibleChatModel({
      ...(config.modelApiKey === undefined ? {} : { apiKey: config.modelApiKey }),
      baseURL: config.modelBaseUrl,
      model: config.modelName
    });
  }
  return new OpenAIResponsesModel({ apiKey: config.openAiApiKey!, model: config.modelName });
}

function readRagCorpusDirectories(env: NodeJS.ProcessEnv): readonly string[] {
  const raw = env.RAG_CORPUS_DIRS;
  if (raw !== undefined && raw.trim().length > 0) {
    return raw.split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0)
      .map((value) => resolve(value));
  }
  const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
  return [
    resolve(repositoryRoot, "rag/corpus"),
    resolve(repositoryRoot, "docs"),
    resolve(repositoryRoot, "prompts"),
    resolve(repositoryRoot, "training/data/samples")
  ];
}

function readPositiveInteger(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

async function createRetriever(config: ServerConfig): Promise<RagRetriever> {
  const documents = await FileRagCorpus.load({ directories: config.ragCorpusDirectories });
  console.log(`${new Date().toISOString()} [rag] indexed documents=${documents.length} dirs=${config.ragCorpusDirectories.join(",")}`);
  return new KeywordRagRetriever(documents);
}

const developmentPuzzles = [
  {
    id: "dev_opening_1" as PuzzleId,
    initialFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" as Fen,
    solution: ["e2e4", "e7e5", "g1f3"] as UciMove[],
    rating: 800,
    themes: ["development"],
    source: "Chess Agent development fixture",
    license: "CC0-1.0"
  }
] as const;
