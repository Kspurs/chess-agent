import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentRuntime,
  LangChainAgentRuntime,
  MemoryTraceSink,
  OllamaChatModel,
  OpenAICompatibleChatModel,
  OpenAIResponsesModel,
  type AgentModel,
  type AgentMessage,
  type AgentRunResult
} from "@chess-agent/agent-runtime";
import {
  AgentToolExecutor,
  type AuditSink,
  type AgentSession
} from "@chess-agent/agent-tools";
import { fenAfterPgnPly, parseUciMove, type Fen, type UciMove } from "@chess-agent/chess-domain";
import { EncryptedLichessCredentialStore, LichessPlatform } from "@chess-agent/platform-adapter";
import { StockfishAnalysisService, UciProcessWorker } from "@chess-agent/engine";
import { GameReviewService, type ReviewArtifact, type ReviewArtifactRepository } from "@chess-agent/review";
import { InMemoryPuzzleRepository, PuzzleService, parseLichessPuzzleCsv, type PuzzleProvider, type PuzzleRecord } from "@chess-agent/puzzle";
import { FileRagCorpus, KeywordRagRetriever, type RagRetriever } from "@chess-agent/rag";
import type { JobId, PuzzleId, SessionId, UserId } from "@chess-agent/shared-types";
import {
  createApi,
  SessionEventStore,
  type AgentRunRequest,
  type AgentRunner,
  type Authenticator,
  type GameSyncService
} from "./index.js";
import { LichessOAuthCoordinator } from "./oauth.js";
import { FileStateStore, type AgentStateRepository } from "./file-store.js";

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly appToken: string;
  readonly appUserId: UserId;
  readonly agentFramework: "custom" | "langchain";
  readonly modelProvider: "ollama" | "openai" | "openai-compatible";
  readonly modelName: string;
  readonly modelBaseUrl: string;
  readonly modelApiKey?: string;
  readonly openAiApiKey?: string;
  readonly lichessClientId: string;
  readonly lichessRedirectUri: string;
  readonly credentialEncryptionKey: Uint8Array;
  readonly stockfishPath: string;
  readonly dataDirectory: string;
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
  const agentFramework = readAgentFramework(env);
  const modelApiKey = env.MODEL_API_KEY;
  const openAiApiKey = env.OPENAI_API_KEY;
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
    agentFramework,
    modelProvider,
    modelName: env.MODEL_NAME ?? defaultModelName(modelProvider),
    modelBaseUrl: env.MODEL_BASE_URL ?? "http://127.0.0.1:11434",
    ...(modelApiKey === undefined ? {} : { modelApiKey }),
    ...(openAiApiKey === undefined ? {} : { openAiApiKey }),
    lichessClientId: required(env, "LICHESS_CLIENT_ID"),
    lichessRedirectUri: required(env, "LICHESS_REDIRECT_URI"),
    credentialEncryptionKey: key,
    stockfishPath: required(env, "STOCKFISH_PATH"),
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
  const state = new FileStateStore(resolve(config.dataDirectory, "state.json"));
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
  const policy = await readFile(new URL("../../../prompts/system.md", import.meta.url), "utf8");
  const skills = await Promise.all(["game-control", "game-review", "puzzle-session"].map((name) =>
    readFile(new URL(`../../../prompts/skills/${name}.md`, import.meta.url), "utf8")
  ));
  const retriever = config.ragEnabled ? await createRetriever(config) : undefined;
  const runner = new ConfiguredAgentRunner(
    config.agentFramework,
    model,
    config.modelName,
    config.modelBaseUrl,
    credentials,
    engine,
    puzzles,
    policy,
    skills,
    retriever,
    config.ragTopK,
    state,
    {
      write: async (record) => {
        console.log(`${record.occurredAt} [tool] ${record.tool} ${record.success ? "ok" : `failed code=${record.errorCode ?? "unknown"} message=${record.errorMessage ?? "unknown"}`} request=${record.requestId}`);
        await state.write(record);
      }
    },
    config.agentTimeoutMs
  );
  const authenticator: Authenticator = {
    authenticate: async (authorization) => authorization === `Bearer ${config.appToken}` ? config.appUserId : undefined
  };
  const oauth = new LichessOAuthCoordinator({
    clientId: config.lichessClientId,
    redirectUri: config.lichessRedirectUri,
    credentials
  });
  const events = new SessionEventStore(await state.loadSessionEvents(), (event) => state.saveEvent(event));
  const gameSync = new LichessGameSyncService(credentials);
  return createApi({
    authenticate: authenticator,
    agent: runner,
    lichessOAuth: oauth,
    eventStore: events,
    gameSync,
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
    localSessionToken: config.appToken,
    connectionStatus: async (userId) => {
      const credential = await credentials.get(userId);
      return credential === undefined ? { lichessConnected: false } : { lichessConnected: true, username: credential.username };
    },
    log: (message) => console.log(`${new Date().toISOString()} ${message}`),
    onInternalError: (error) => console.error("API request failed", error)
  });
}

class LichessGameSyncService implements GameSyncService {
  readonly #watchers = new Map<string, AbortController>();

  constructor(private readonly credentials: EncryptedLichessCredentialStore) {}

  watch(userId: UserId, sessionId: SessionId, gameId: string, events: SessionEventStore): void {
    const key = `${sessionId}:${gameId}`;
    if (this.#watchers.has(key)) return;
    const controller = new AbortController();
    this.#watchers.set(key, controller);
    const platform = new LichessPlatform({ credentials: this.credentials, userId });
    void this.#run(platform, sessionId, gameId, events, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error("Lichess game synchronization failed", error);
      })
      .finally(() => this.#watchers.delete(key));
  }

  async close(): Promise<void> {
    for (const controller of this.#watchers.values()) controller.abort();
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
            status: update.status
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
        const timer = setTimeout(resolve, retryMs);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      retryMs = Math.min(retryMs * 2, 30_000);
    }
  }
}

class ConfiguredAgentRunner implements AgentRunner {
  readonly #sessions = new Map<SessionId, AgentSession>();
  readonly #history = new Map<SessionId, AgentMessage[]>();
  readonly #reviews = new Map<UserId, GameReviewService>();
  readonly #reviewWatchers = new Map<string, AbortController>();

  constructor(
    private readonly agentFramework: ServerConfig["agentFramework"],
    private readonly model: AgentModel,
    private readonly modelName: string,
    private readonly modelBaseUrl: string,
    private readonly credentials: EncryptedLichessCredentialStore,
    private readonly engine: StockfishAnalysisService,
    private readonly puzzles: PuzzleService,
    private readonly policy: string,
    private readonly skills: readonly string[],
    private readonly retriever: RagRetriever | undefined,
    private readonly retrievalLimit: number,
    private readonly state: AgentStateRepository & ReviewArtifactRepository,
    private readonly audit: AuditSink,
    private readonly timeoutMs: number
  ) {}

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const platform = new LichessPlatform({ credentials: this.credentials, userId: request.userId });
    const reviews = this.#reviews.get(request.userId) ?? new GameReviewService(platform, this.engine, {}, this.state);
    this.#reviews.set(request.userId, reviews);
    const stored = await this.state.load(request.userId, request.sessionId);
    const session = this.#sessions.get(request.sessionId) ?? stored?.session ?? { id: request.sessionId, mode: "idle" as const };
    const tools = new AgentToolExecutor({
      requestId: request.requestId,
      userId: request.userId,
      session,
      platform,
      reviews,
      puzzles: this.puzzles,
      audit: this.audit
    });
    const runtime = this.agentFramework === "langchain"
      ? new LangChainAgentRuntime(tools, new MemoryTraceSink(), {
          systemPolicy: this.policy,
          skills: this.skills,
          ...(this.retriever === undefined ? {} : { retriever: this.retriever }),
          retrievalLimit: this.retrievalLimit,
          timeoutMs: this.timeoutMs,
          model: this.modelName,
          baseUrl: this.modelBaseUrl,
          contextLength: 8_192
        })
      : new AgentRuntime(this.model, tools, new MemoryTraceSink(), {
          systemPolicy: this.policy,
          skills: this.skills,
          ...(this.retriever === undefined ? {} : { retriever: this.retriever }),
          retrievalLimit: this.retrievalLimit,
          timeoutMs: this.timeoutMs
        });
    const result = await runtime.run(request.message, compactConversationHistory(this.#history.get(request.sessionId) ?? stored?.history ?? []));
    const history = compactConversationHistory([...(this.#history.get(request.sessionId) ?? stored?.history ?? []), ...result.messages]);
    const updatedSession = updateSession(session, result);
    this.#history.set(request.sessionId, history);
    this.#sessions.set(request.sessionId, updatedSession);
    await this.state.save(request.userId, { session: updatedSession, history });
    return result;
  }

  watchReview(userId: UserId, sessionId: SessionId, rawJobId: string, events: SessionEventStore): void {
    const key = `${sessionId}:${rawJobId}`;
    if (this.#reviewWatchers.has(key)) return;
    const reviews = this.#reviews.get(userId);
    if (reviews === undefined) return;
    const controller = new AbortController();
    this.#reviewWatchers.set(key, controller);
    void this.#pollReview(reviews, rawJobId as JobId, sessionId, events, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error("Review progress synchronization failed", error);
      })
      .finally(() => this.#reviewWatchers.delete(key));
  }

  async close(): Promise<void> {
    for (const controller of this.#reviewWatchers.values()) controller.abort();
    this.#reviewWatchers.clear();
  }

  async #pollReview(reviews: GameReviewService, jobId: JobId, sessionId: SessionId, events: SessionEventStore, signal: AbortSignal): Promise<void> {
    let lastProgress = -1;
    while (!signal.aborted) {
      const job = await reviews.getJob(jobId);
      if (job.progress !== lastProgress) {
        lastProgress = job.progress;
        events.publish(sessionId, "analysis.progress", { jobId, progress: job.progress });
      }
      if (job.status === "succeeded" && job.result !== undefined) {
        this.#publishCompletedReview(jobId, job.result, sessionId, events);
        return;
      }
      if (job.status === "failed") {
        events.publish(sessionId, "analysis.failed", { jobId, message: job.error?.message ?? "Review failed" });
        return;
      }
      await abortableDelay(500, signal);
    }
  }

  #publishCompletedReview(jobId: JobId, review: ReviewArtifact, sessionId: SessionId, events: SessionEventStore): void {
    events.publish(sessionId, "analysis.completed", { jobId, reviewId: review.id });
    events.publish(sessionId, "review.completed", {
      reviewId: review.id,
      gameId: review.gameId,
      criticalMoments: review.criticalMoments,
      positions: review.positions
    });
  }
}

function compactConversationHistory(history: readonly AgentMessage[]): AgentMessage[] {
  return history
    .filter((message) => {
      if (message.role === "system" || message.role === "tool") return false;
      if (message.role === "assistant" && message.toolCalls !== undefined) return false;
      return message.content.trim().length > 0;
    })
    .slice(-24)
    .map((message) => ({ ...message, content: truncateHistoryContent(message.content) }));
}

function truncateHistoryContent(content: string): string {
  const limit = 4_000;
  return content.length <= limit ? content : `${content.slice(0, limit)}\n[truncated]`;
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

function abortableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

function updateSession(current: AgentSession, result: AgentRunResult): AgentSession {
  let next = current;
  for (const message of result.messages) {
    if (message.role !== "tool") continue;
    try {
      const parsed = JSON.parse(message.content) as { ok?: boolean; value?: Record<string, unknown> };
      if (!parsed.ok || parsed.value === undefined) continue;
      const game = parsed.value.game;
      if (typeof game === "object" && game !== null && typeof (game as Record<string, unknown>).id === "string") {
        next = {
          id: current.id,
          mode: (game as Record<string, unknown>).status === "started" ? "playing" : "idle",
          activeGameId: (game as Record<string, unknown>).id as never
        };
      } else if (typeof parsed.value.puzzleId === "string") {
        next = {
          id: current.id,
          mode: "puzzle",
          activePuzzleId: parsed.value.puzzleId as PuzzleId,
          ...(current.activeGameId === undefined ? {} : { activeGameId: current.activeGameId })
        };
      }
    } catch {
      // Ignore malformed internal trace data when deriving convenience session state.
    }
  }
  return next;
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
