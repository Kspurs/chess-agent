import { registerReviewImports } from "./review-imports.js";
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { AgentRuntimeError, type AgentRunResult } from "@chess-agent/agent-runtime";
import { ChessRules, parseFen, type Fen } from "@chess-agent/chess-domain";
import { EVENT_PROTOCOL_VERSION, type PlatformEvent } from "@chess-agent/event-protocol";
import type { ReviewArtifact } from "@chess-agent/review";
import type { EventId, JobId, SessionId, UserId } from "@chess-agent/shared-types";
import { registerAccounts, socialCookie, type AccountApiOptions } from "./accounts.js";
import { createNewsReader } from "./news.js";
import { openingLines, openings, replayOpening } from "./openings.js";
import { ApiHttpError, requireInteger, requireRecord, requireString, requireUser, workflowError } from "./http.js";
import { registerWorkflows, reviewLine, type ProductWorkflows } from "./workflows.js";
import { registerSeeks } from "./seeks.js";
import { registerDeepReview } from "./deep-review.js";
import { registerStrength, type StrengthOptions } from "./strength.js";
import { registerMeetups, type MeetupStore } from "./meetups.js";
import { registerCommunity, type CommunityStore } from "./community.js";

export type { Authenticator } from "./http.js";

export interface AgentRunRequest {
  readonly requestId: string;
  readonly userId: UserId;
  readonly sessionId: SessionId;
  readonly message: string;
  readonly reportEvidence?: string;
  readonly reviewContext?: {
    readonly artifact: ReviewArtifact;
    readonly ply?: number;
    readonly variation?: { readonly step: number; readonly fen: Fen };
  };
}

export interface AgentRunner {
  run(request: AgentRunRequest): Promise<AgentRunResult>;
  watchReview?(userId: UserId, sessionId: SessionId, jobId: string, events: SessionEventStore): void;
  close?(): Promise<void>;
}

export interface GameSyncService {
  watch(userId: UserId, sessionId: SessionId, gameId: string, events: SessionEventStore): void;
  stop?(sessionId: SessionId, gameId: string): void;
  close(): Promise<void>;
}

export interface PositionAnalysisResult {
  readonly fen: string;
  readonly perspective: "white" | "black";
  readonly score: { readonly type: "centipawn" | "mate"; readonly value: number };
  readonly bestMove?: string;
  readonly bestLine: readonly string[];
  readonly depth: number;
}

export interface PositionAnalyzer {
  analyze(fen: Fen): Promise<PositionAnalysisResult>;
}

export interface PuzzleMoveResult {
  readonly correct: boolean;
  readonly complete: boolean;
  readonly fen: string;
  readonly opponentMove?: string;
  readonly message: string;
}

export interface PuzzleMoveService {
  submitMove(userId: UserId, puzzleId: string, move: string): Promise<PuzzleMoveResult>;
}

export interface ApiOptions extends AccountApiOptions {
  readonly meetups?: { store: MeetupStore; key: Uint8Array };
  readonly community?: { store: CommunityStore; key: Uint8Array };
  readonly agent: AgentRunner;
  readonly eventStore?: SessionEventStore;
  readonly rateLimitPerMinute?: number;
  readonly takeCoachRequest?: (user: UserId) => Promise<boolean>;
  readonly now?: () => Date;
  readonly onInternalError?: (error: unknown) => void;
  readonly gameSync?: GameSyncService;
  readonly positionAnalyzer?: PositionAnalyzer;
  readonly strength?: StrengthOptions;
  readonly puzzleMoves?: PuzzleMoveService;
  readonly workflows?: ProductWorkflows;
  readonly log?: (message: string) => void;
}

export function createApi(options: ApiOptions): FastifyInstance {
  const app = Fastify({ logger: false, genReqId: () => randomUUID() });
  const events = options.eventStore ?? new SessionEventStore();
  const owners = new Map<SessionId, UserId>();
  const limiter = new UserRateLimiter(options.rateLimitPerMinute ?? 30, options.now);
  const startedAt = new Map<string, number>();
  const readNews = createNewsReader();

  app.addHook("onRequest", async (request) => {
    startedAt.set(request.id, Date.now());
    options.log?.(`[api] --> ${request.method} ${request.url.split("?", 1)[0]} request=${request.id}`);
  });
  app.addHook("onResponse", async (request, reply) => {
    const elapsed = Date.now() - (startedAt.get(request.id) ?? Date.now());
    startedAt.delete(request.id);
    options.log?.(`[api] <-- ${request.method} ${request.url.split("?", 1)[0]} status=${reply.statusCode} duration=${elapsed}ms request=${request.id}`);
  });

  app.setErrorHandler((error, _request, reply) => {
    const failure = workflowError(error);
    const status = failure?.status ?? 500;
    if (status === 500) options.onInternalError?.(error);
    const code = failure?.code ?? "INTERNAL";
    const message = failure?.message ?? "Internal server error";
    void reply.status(status).send({ error: { code, message } });
  });

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/v1/news", async (_request, reply) => {
    const news = await readNews();
    return reply.code(news.items.length ? 200 : 503).send(news);
  });

  app.get<{ Querystring: { preview?: string } }>("/v1/openings", async (request) => ({
    items: request.query.preview === "1" ? openings.slice(0, 1) : openings
  }));
  app.get<{ Querystring: { family?: string } }>("/v1/openings/lines", async (request, reply) => {
    const { family } = request.query;
    reply.header("Cache-Control", "public, max-age=3600");
    return { items: family ? openingLines.filter((line) => line.familyId === family) : openingLines };
  });
  app.get<{ Querystring: { moves?: string } }>("/v1/openings/replay", async (request) => {
    const line = openingLines.find((item) => item.moves === request.query.moves);
    if (!line) throw new ApiHttpError(404, "NOT_FOUND", "未收录这条开局路线");
    return { positions: replayOpening(line.moves) };
  });

  registerAccounts(app, options);
  const checkPlay = (user: UserId) => requireAnalysisAllowed(user, options.workflows);
  const takeCoach = options.takeCoachRequest ?? (async (user: UserId) => limiter.take(user));
  const strength = options.strength
    ? registerStrength(app, options.authenticate, options.strength, checkPlay, options.now) : undefined;
  const socialAuth = options.localSessionToken === undefined ? options.authenticate : {
    cookieName: socialCookie,
    verifyCookie: (token: string) => options.browserSessions?.verify(token),
    authenticate: (value: string | undefined) => options.authenticate.authenticate(value)
  };
  const writes = new UserRateLimiter(30, options.now);
  function takeSocialWrite(user: UserId) {
    if (!writes.take(user)) throw new ApiHttpError(429, "RATE_LIMITED", "操作过于频繁，请稍后重试");
  }
  if (options.meetups) registerMeetups(app, socialAuth, options.meetups.store, options.meetups.key, takeSocialWrite, options.now);
  if (options.community) registerCommunity(app, socialAuth, options.community.store, options.community.key, takeSocialWrite, options.now);

  app.post("/v1/analysis/position", async (request) => {
    const userId = await requireUser(request, options.authenticate);
    await requireAnalysisAllowed(userId, options.workflows);
    if (options.positionAnalyzer === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Stockfish analysis is not configured");
    const body = requireRecord(request.body);
    let fen: Fen;
    try {
      fen = parseFen(body.fen);
    } catch {
      throw new ApiHttpError(400, "BAD_REQUEST", "fen is invalid");
    }
    return options.positionAnalyzer.analyze(fen);
  });

  const workflows = options.workflows;
  if (workflows !== undefined) {
    const imports = new UserRateLimiter(15, options.now);
    registerReviewImports(app, options.authenticate, workflows, checkPlay, owner => imports.take(owner), options.strength?.loadGames);
    registerWorkflows(app, workflows, options.authenticate, events, owners, options.gameSync);
    registerSeeks(app, options.authenticate, workflows);
    registerDeepReview(app, options, workflows, strength, checkPlay, takeCoach);
  }

  app.post<{ Params: { puzzleId: string } }>("/v1/puzzles/:puzzleId/moves", async (request) => {
    const userId = await requireUser(request, options.authenticate);
    if (options.puzzleMoves === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Puzzle play is not configured");
    const puzzleId = requireString(request.params.puzzleId, "puzzleId", 1, 128);
    const body = requireRecord(request.body);
    const move = requireString(body.move, "move", 4, 5);
    try {
      const result = await options.puzzleMoves.submitMove(userId, puzzleId, move);
      return body.includeLegalMoves === true && !result.complete
        ? { ...result, legalMoves: new ChessRules(result.fen).legalMoves().map(({ uci }) => uci) }
        : result;
    } catch (error) {
      if (error instanceof Error && error.name === "PuzzleServiceError" && "code" in error) {
        const status = error.code === "NOT_FOUND" ? 404 : error.code === "COMPLETED" ? 409 : 400;
        throw new ApiHttpError(status, String(error.code), error.message);
      }
      throw error;
    }
  });

  app.post("/v1/agent/runs", async (request, reply) => {
    const userId = await requireUser(request, options.authenticate);
    const allowed = await takeCoach(userId);
    if (!allowed) throw new ApiHttpError(429, "RATE_LIMITED", "Too many requests");
    const body = requireRecord(request.body);
    const message = requireString(body.message, "message", 1, 20_000);
    const sessionId = body.sessionId === undefined
      ? randomUUID() as SessionId
      : requireString(body.sessionId, "sessionId", 1, 128) as SessionId;
    const owner = owners.get(sessionId);
    if (owner !== undefined && owner !== userId) throw new ApiHttpError(403, "FORBIDDEN", "Session belongs to another user");
    owners.set(sessionId, userId);

    await requireAnalysisAllowed(userId, options.workflows);
    let context: AgentRunRequest["reviewContext"];
    if (body.review !== undefined) {
      if (workflows === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Review is not configured");
      const reviewContext = requireRecord(body.review);
      const jobId = requireString(reviewContext.jobId, "jobId", 1, 128) as JobId;
      const job = await workflows.reviews(userId).getJob(jobId, userId);
      if (job.status !== "succeeded" || job.result === undefined) {
        throw new ApiHttpError(409, "NOT_COMPLETED", "The review is not ready");
      }
      const ply = reviewContext.ply === undefined ? undefined : requireInteger(reviewContext.ply, "ply", 0, Number.MAX_SAFE_INTEGER);
      if (ply !== undefined && !job.result.positions?.some((position) => position.ply === ply)) {
        throw new ApiHttpError(400, "BAD_REQUEST", "The selected position is not in the review");
      }
      context = { artifact: job.result, ...(ply === undefined ? {} : { ply }) };
      if (reviewContext.variationStep !== undefined) {
        const moment = ply === undefined ? undefined : job.result.criticalMoments.find((entry) => entry.ply === ply + 1);
        if (!moment) throw new ApiHttpError(400, "BAD_REQUEST", "Select a critical moment for the variation");
        const step = requireInteger(reviewContext.variationStep, "variationStep", 1, moment.bestLine.length);
        const { fen } = reviewLine(moment).positions[step - 1]!;
        context = { ...context, variation: { step, fen } };
      }
    }
    const started = Date.now();
    const mode = context?.variation ? "variation" : context ? "review" : "chat";
    const trace = `request=${request.id} mode=${mode}`;
    options.log?.(`[agent] start ${trace}`);
    let result: AgentRunResult;
    try {
      result = await options.agent.run({
        requestId: request.id, userId, sessionId, message,
        ...(context === undefined ? {} : { reviewContext: context })
      });
    } catch (error) {
      const code = error instanceof AgentRuntimeError ? error.code : "INTERNAL";
      options.log?.(`[agent] failed ${trace} durationMs=${Date.now() - started} code=${code}`);
      if (code === "TIMEOUT") throw new ApiHttpError(504, code, "The coach timed out. Please try again.");
      if (code === "MODEL_FAILURE" || code === "INVALID_MODEL_OUTPUT") {
        throw new ApiHttpError(502, code, "The coach is temporarily unavailable. Please try again.");
      }
      throw error;
    }
    const { inputTokens, outputTokens } = result.usage;
    options.log?.(`[agent] complete ${trace} durationMs=${Date.now() - started} steps=${result.steps} inputTokens=${inputTokens} outputTokens=${outputTokens}`);
    publishToolEvents(events, sessionId, userId, result);
    for (const gameId of activeGameReferences(result)) options.gameSync?.watch(userId, sessionId, gameId, events);
    for (const jobId of startedReviewReferences(result)) options.agent.watchReview?.(userId, sessionId, jobId, events);
    events.publish(sessionId, "agent.message.delta", { text: result.message });
    events.publish(sessionId, "agent.message.completed", { messageId: randomUUID() });
    for (const action of result.actions) {
      if (action.resourceId === undefined) continue;
      const panel = action.type === "open_game" ? "game" : action.type === "open_review" ? "review" : action.type === "open_puzzle" ? "puzzle" : undefined;
      if (panel !== undefined) events.publish(sessionId, "ui.open_panel", { panel, resourceId: action.resourceId });
    }
    return reply.status(200).send({ sessionId, result });
  });

  app.get<{ Params: { sessionId: string }; Querystring: { after?: string } }>(
    "/v1/sessions/:sessionId/events/snapshot",
    async (request) => {
      const userId = await requireUser(request, options.authenticate);
      const sessionId = requireOwnedSession(request.params.sessionId, userId, owners);
      const after = parseSequence(request.query.after);
      return { events: events.list(sessionId, after) };
    }
  );

  app.get<{ Params: { sessionId: string }; Querystring: { after?: string } }>(
    "/v1/sessions/:sessionId/events",
    async (request, reply) => {
      const userId = await requireUser(request, options.authenticate);
      const sessionId = requireOwnedSession(request.params.sessionId, userId, owners);
      const after = parseSequence(request.query.after ?? request.headers["last-event-id"]);
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive"
      });
      for (const event of events.list(sessionId, after)) writeSse(reply.raw, event);
      const unsubscribe = events.subscribe(sessionId, (event) => writeSse(reply.raw, event));
      const heartbeat = setInterval(() => reply.raw.write(": heartbeat\n\n"), 15_000);
      reply.raw.once("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
    }
  );

  app.addHook("onClose", async () => {
    await options.gameSync?.close();
    await options.agent.close?.();
  });

  return app;
}

export * from "./oauth.js";

export class SessionEventStore {
  readonly #events = new Map<SessionId, PlatformEvent[]>();
  readonly #listeners = new Map<SessionId, Set<(event: PlatformEvent) => void>>();

  constructor(initial: Readonly<Record<string, readonly PlatformEvent[]>> = {}, private readonly persist?: (event: PlatformEvent) => Promise<void>) {
    for (const [sessionId, values] of Object.entries(initial)) this.#events.set(sessionId as SessionId, [...values]);
  }

  publish<Type extends PlatformEvent["type"]>(sessionId: SessionId, type: Type, payload: Extract<PlatformEvent, { type: Type }>["payload"]): PlatformEvent {
    const values = this.#events.get(sessionId) ?? [];
    const event = {
      version: EVENT_PROTOCOL_VERSION,
      id: randomUUID() as EventId,
      sessionId,
      sequence: (values.at(-1)?.sequence ?? 0) + 1,
      occurredAt: new Date().toISOString(),
      type,
      payload
    } as PlatformEvent;
    values.push(event);
    this.#events.set(sessionId, values.slice(-1_000));
    void this.persist?.(event).catch(() => undefined);
    for (const listener of this.#listeners.get(sessionId) ?? []) listener(event);
    return event;
  }

  list(sessionId: SessionId, afterSequence = 0): readonly PlatformEvent[] {
    return (this.#events.get(sessionId) ?? []).filter(({ sequence }) => sequence > afterSequence);
  }

  subscribe(sessionId: SessionId, listener: (event: PlatformEvent) => void): () => void {
    const listeners = this.#listeners.get(sessionId) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(sessionId, listeners);
    return () => listeners.delete(listener);
  }
}

class UserRateLimiter {
  readonly #requests = new Map<UserId, number[]>();
  readonly #now: () => Date;

  constructor(private readonly limit: number, now: (() => Date) | undefined) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("rate limit must be positive");
    this.#now = now ?? (() => new Date());
  }

  take(userId: UserId): boolean {
    const cutoff = this.#now().getTime() - 60_000;
    const recent = (this.#requests.get(userId) ?? []).filter((time) => time > cutoff);
    if (recent.length >= this.limit) return false;
    recent.push(this.#now().getTime());
    this.#requests.set(userId, recent);
    return true;
  }
}

async function requireAnalysisAllowed(userId: UserId, workflows: ApiOptions["workflows"]): Promise<void> {
  if (workflows !== undefined && await workflows.hasOngoingGames(userId)) {
    throw new ApiHttpError(403, "FORBIDDEN", "Analysis and coaching are available after your ongoing Lichess games end.");
  }
}

function requireOwnedSession(value: string, userId: UserId, owners: Map<SessionId, UserId>): SessionId {
  const sessionId = requireString(value, "sessionId", 1, 128) as SessionId;
  if (owners.get(sessionId) !== userId) throw new ApiHttpError(404, "NOT_FOUND", "Session was not found");
  return sessionId;
}

function parseSequence(value: string | string[] | undefined): number {
  if (value === undefined) return 0;
  const parsed = Number.parseInt(Array.isArray(value) ? value[0] ?? "" : value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new ApiHttpError(400, "BAD_REQUEST", "Invalid event cursor");
  return parsed;
}

function writeSse(stream: NodeJS.WritableStream, event: PlatformEvent): void {
  stream.write(`id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

function publishToolEvents(events: SessionEventStore, sessionId: SessionId, userId: UserId, result: AgentRunResult): void {
  const calls = new Map<string, { name: string; arguments: unknown }>();
  for (const message of result.messages) {
    if (message.role === "assistant") for (const call of message.toolCalls ?? []) calls.set(call.id, call);
  }
  for (const message of result.messages) {
    if (message.role !== "tool") continue;
    try {
      const resultValue = JSON.parse(message.content) as unknown;
      if (typeof resultValue !== "object" || resultValue === null || !(resultValue as Record<string, unknown>).ok) continue;
      const value = (resultValue as { value?: unknown }).value;
      if (typeof value !== "object" || value === null) continue;
      const call = calls.get(message.toolCallId);
      const args = typeof call?.arguments === "object" && call.arguments !== null ? call.arguments as Record<string, unknown> : {};
      if (message.name === "create_puzzle" && typeof (value as Record<string, unknown>).puzzleId === "string") {
        const puzzle = (value as Record<string, unknown>).puzzle;
        if (typeof puzzle === "object" && puzzle !== null) {
          const record = puzzle as Record<string, unknown>;
          if (typeof record.initialFen === "string" && typeof record.rating === "number" && Array.isArray(record.themes)) {
            events.publish(sessionId, "puzzle.started", {
              puzzleId: (value as { puzzleId: string }).puzzleId as never,
              fen: record.initialFen,
              rating: record.rating,
              themes: record.themes.filter((theme): theme is string => typeof theme === "string")
            });
          }
        }
      }
      if (message.name === "submit_puzzle_move" && typeof args.puzzleId === "string") {
        const record = value as Record<string, unknown>;
        if (typeof record.correct === "boolean" && typeof record.message === "string") {
          events.publish(sessionId, "puzzle.feedback", {
            puzzleId: args.puzzleId as never,
            correct: record.correct,
            message: record.message
          });
        }
      }
      if (message.name === "get_review") {
        const record = value as Record<string, unknown>;
        const review = record.result;
        if (record.status === "succeeded" && typeof record.id === "string" && typeof review === "object" && review !== null && typeof (review as Record<string, unknown>).id === "string") {
          const reviewRecord = review as Record<string, unknown>;
          events.publish(sessionId, "analysis.completed", {
            jobId: record.id as never,
            reviewId: (review as { id: string }).id as never
          });
          if (typeof reviewRecord.gameId === "string" && Array.isArray(reviewRecord.criticalMoments)) {
            events.publish(sessionId, "review.completed", {
              reviewId: reviewRecord.id as never,
              gameId: reviewRecord.gameId as never,
              criticalMoments: reviewRecord.criticalMoments as never,
              ...(Array.isArray(reviewRecord.positions) ? { positions: reviewRecord.positions as never } : {})
            });
          }
        }
      }
      const record = firstGameRecord(value);
      if (record === undefined) continue;
      if (typeof record.id !== "string" || typeof record.currentFen !== "string") continue;
      const moves = Array.isArray(record.moves) ? record.moves : [];
      const lastMove = moves.length > 0 && typeof moves.at(-1) === "object" && moves.at(-1) !== null
        ? (moves.at(-1) as Record<string, unknown>).uci
        : undefined;
      events.publish(sessionId, "board.position_changed", {
        gameId: record.id as never,
        fen: record.currentFen,
        ...(typeof lastMove === "string" ? { lastMove } : {}),
        moves: moves.flatMap((move) => {
          if (typeof move !== "object" || move === null) return [];
          const value = move as Record<string, unknown>;
          return typeof value.san === "string" && typeof value.uci === "string" ? [{ san: value.san, uci: value.uci }] : [];
        }),
        ...(typeof record.status === "string" ? { status: record.status } : {}),
        ...(record.blackUserId === userId ? { orientation: "black" as const } : { orientation: "white" as const })
      });
    } catch {
      // Tool messages are internal JSON; malformed content simply emits no board event.
    }
  }
}

function firstGameRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.game === "object" && record.game !== null) return record.game as Record<string, unknown>;
  if (!Array.isArray(record.items)) return undefined;
  for (const item of record.items) {
    if (typeof item !== "object" || item === null) continue;
    const game = (item as Record<string, unknown>).game;
    if (typeof game === "object" && game !== null) return game as Record<string, unknown>;
  }
  return undefined;
}

function activeGameReferences(result: AgentRunResult): string[] {
  const ids = new Set<string>();
  for (const message of result.messages) {
    if (message.role !== "tool") continue;
    try {
      const parsed = JSON.parse(message.content) as { ok?: boolean; value?: unknown };
      if (!parsed.ok) continue;
      for (const game of gameRecords(parsed.value)) {
        if (typeof game.id === "string" && (game.status === "started" || game.status === "created")) ids.add(game.id);
      }
    } catch {
      // Ignore malformed internal tool messages.
    }
  }
  return [...ids];
}

function gameRecords(value: unknown): Record<string, unknown>[] {
  if (typeof value !== "object" || value === null) return [];
  const record = value as Record<string, unknown>;
  const games: Record<string, unknown>[] = [];
  if (typeof record.game === "object" && record.game !== null) games.push(record.game as Record<string, unknown>);
  if (Array.isArray(record.items)) {
    for (const item of record.items) {
      if (typeof item !== "object" || item === null) continue;
      const game = (item as Record<string, unknown>).game;
      if (typeof game === "object" && game !== null) games.push(game as Record<string, unknown>);
    }
  }
  return games;
}

function startedReviewReferences(result: AgentRunResult): string[] {
  const ids = new Set<string>();
  for (const message of result.messages) {
    if (message.role !== "tool" || message.name !== "review_game") continue;
    try {
      const parsed = JSON.parse(message.content) as { ok?: boolean; value?: { jobId?: unknown } };
      if (parsed.ok && typeof parsed.value?.jobId === "string") ids.add(parsed.value.jobId);
    } catch {
      // Ignore malformed internal tool messages.
    }
  }
  return [...ids];
}
