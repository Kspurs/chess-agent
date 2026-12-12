import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { ChessRules } from "@chess-agent/chess-domain";
import { PlatformError, type ChessPlatform, type VersionedGame } from "@chess-agent/platform-adapter";
import type { PuzzleService } from "@chess-agent/puzzle";
import type { CriticalMoment, GameReviewService } from "@chess-agent/review";
import type { GameId, JobId, PuzzleId, SessionId, UserId } from "@chess-agent/shared-types";
import { ApiHttpError, requireInteger, requireRecord, requireString, requireUser, type Authenticator } from "./http.js";
import type { GameSyncService, SessionEventStore } from "./index.js";

export interface ProductWorkflows {
  readonly platform: (userId: UserId) => ChessPlatform;
  readonly reviews: (userId: UserId) => Pick<GameReviewService, "startReview" | "getJob">;
  readonly puzzles: Pick<PuzzleService, "createPuzzle" | "getPuzzle" | "getHint" | "trainingProfile">;
  readonly hasOngoingGames: (userId: UserId) => Promise<boolean>;
}

export function reviewLine({ ply, fenBefore, bestLine }: CriticalMoment) {
  const rules = new ChessRules(fenBefore);
  return { ply, positions: bestLine.map((move) => {
    const played = rules.makeMove(move);
    return { fen: played.fenAfter, san: played.san, uci: played.uci };
  }) };
}

export function registerWorkflows(
  app: FastifyInstance,
  workflows: ProductWorkflows,
  authenticate: Authenticator,
  events: SessionEventStore,
  owners: Map<SessionId, UserId>,
  gameSync: GameSyncService | undefined
): void {
  const pendingChallenges = new Map<GameId, VersionedGame>();
  const gameSessions = new Map<GameId, Map<UserId, SessionId>>();
  const gameFor = async (userId: UserId, gameId: GameId): Promise<VersionedGame> => {
    const pending = pendingChallenges.get(gameId);
    let state: VersionedGame;
    try {
      state = await workflows.platform(userId).getGame(gameId);
      if (state.game.status !== "created") pendingChallenges.delete(gameId);
    } catch (error) {
      if (pending === undefined || !(error instanceof PlatformError) || error.code !== "NOT_FOUND") throw error;
      state = pending;
    }
    if (state.game.whiteUserId !== userId && state.game.blackUserId !== userId) {
      throw new ApiHttpError(404, "NOT_FOUND", "Game was not found");
    }
    return state;
  };

  function gameSession(userId: UserId, state: VersionedGame) {
    const result = gameView(state, userId);
    if (state.game.variant !== "standard" || (state.game.status !== "created" && state.game.status !== "started")) return result;
    const sessions = gameSessions.get(state.game.id) ?? new Map<UserId, SessionId>();
    let sessionId = sessions.get(userId);
    if (sessionId === undefined) {
      sessionId = randomUUID() as SessionId;
      owners.set(sessionId, userId);
      sessions.set(userId, sessionId);
      gameSessions.set(state.game.id, sessions);
    }
    gameSync?.watch(userId, sessionId, state.game.id, events);
    return { ...result, sessionId };
  }

  app.get("/v1/games", async (request) => {
    const userId = await requireUser(request, authenticate);
    const { items } = await workflows.platform(userId).listRecentGames(userId, { limit: 12 });
    const listed = new Set(items.map(({ game }) => game.id));
    const pending = [...pendingChallenges.values()].filter(({ game }) => !listed.has(game.id)
      && (game.whiteUserId === userId || game.blackUserId === userId));
    return { items: [...pending, ...items].map((game) => gameView(game, userId)) };
  });

  app.get("/v1/challenges", async (request) => {
    const platform = workflows.platform(await requireUser(request, authenticate));
    if (platform.listChallenges === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Challenges are not configured");
    return platform.listChallenges();
  });

  app.post<{ Params: { id: string } }>("/v1/challenges/:id/respond", async (request) => {
    const platform = workflows.platform(await requireUser(request, authenticate));
    if (platform.respondToChallenge === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Challenges are not configured");
    const id = requireString(request.params.id, "id", 1, 128);
    const { accept } = requireRecord(request.body);
    if (typeof accept !== "boolean") throw new ApiHttpError(400, "BAD_REQUEST", "accept is invalid");
    await platform.respondToChallenge(id, accept);
    return { accepted: accept };
  });

  app.post<{ Params: { id: string } }>("/v1/challenges/:id/cancel", async (request) => {
    const userId = await requireUser(request, authenticate);
    const id = requireString(request.params.id, "id", 1, 128) as GameId;
    await workflows.platform(userId).cancelChallenge(id, userId);
    pendingChallenges.delete(id);
    const sessionId = gameSessions.get(id)?.get(userId);
    if (sessionId !== undefined) {
      gameSync?.stop?.(sessionId, id);
      events.publish(sessionId, "game.completed", { gameId: id, result: "*" });
      gameSessions.get(id)?.delete(userId);
    }
    return { cancelled: true };
  });

  app.post("/v1/games", async (request, reply) => {
    const userId = await requireUser(request, authenticate);
    const body = requireRecord(request.body);
    const { mode, color } = body;
    if (mode !== "human" && mode !== "computer") throw new ApiHttpError(400, "BAD_REQUEST", "mode is invalid");
    if (color !== "white" && color !== "black") throw new ApiHttpError(400, "BAD_REQUEST", "color is invalid");
    const operationId = requireString(body.operationId, "operationId", 1, 128);
    const opponentUsername = mode === "human" ? requireString(body.opponentUsername, "opponentUsername", 1, 64).trim() : undefined;
    const computerLevel = mode === "computer" ? requireInteger(body.computerLevel ?? 3, "computerLevel", 1, 8) : undefined;
    const initialSeconds = requireInteger(body.initialSeconds ?? 300, "initialSeconds", 15, 10800);
    const incrementSeconds = requireInteger(body.incrementSeconds ?? 3, "incrementSeconds", 0, 60);
    const daysPerTurn = mode === "human" && body.daysPerTurn !== undefined ? requireInteger(body.daysPerTurn, "daysPerTurn", 1, 14) : undefined;
    if (body.rated !== undefined && typeof body.rated !== "boolean") throw new ApiHttpError(400, "BAD_REQUEST", "rated is invalid");
    const state = await workflows.platform(userId).createGame({
      requesterUserId: userId, mode, color,
      ...(daysPerTurn === undefined ? { initialMs: initialSeconds * 1000, incrementMs: incrementSeconds * 1000 } : { daysPerTurn }),
      ...(mode === "human" && typeof body.rated === "boolean" ? { rated: body.rated } : {}),
      ...(opponentUsername === undefined ? {} : { opponentUsername }),
      ...(computerLevel === undefined ? {} : { computerLevel })
    }, `${userId}:${operationId}`);
    if (state.game.status === "created") pendingChallenges.set(state.game.id, state);
    return reply.code(201).send(gameSession(userId, state));
  });

  app.post<{ Params: { gameId: string } }>("/v1/games/:gameId/session", async (request) => {
    const userId = await requireUser(request, authenticate);
    const gameId = requireString(request.params.gameId, "gameId", 1, 128) as GameId;
    return gameSession(userId, await gameFor(userId, gameId));
  });

  app.get<{ Params: { gameId: string } }>("/v1/games/:gameId/pgn", async (request) => {
    const userId = await requireUser(request, authenticate);
    const gameId = requireString(request.params.gameId, "gameId", 1, 128) as GameId;
    const { game } = await gameFor(userId, gameId);
    if (game.status === "created" || game.status === "started") throw new ApiHttpError(409, "NOT_COMPLETED", "Game is not completed");
    return { pgn: await workflows.platform(userId).exportPgn(gameId) };
  });

  app.post<{ Params: { gameId: string } }>("/v1/games/:gameId/rematch", async (request) => {
    const userId = await requireUser(request, authenticate);
    const gameId = requireString(request.params.gameId, "gameId", 1, 128) as GameId;
    const { game } = await gameFor(userId, gameId);
    if (game.status === "created" || game.status === "started" || game.mode !== "human") {
      throw new ApiHttpError(409, "INVALID_STATE", "Rematches require a completed game against another player");
    }
    await workflows.platform(userId).requestRematch(gameId, userId);
    return { requested: true };
  });

  app.post<{ Params: { gameId: string } }>("/v1/games/:gameId/moves", async (request) => {
    const userId = await requireUser(request, authenticate);
    const gameId = requireString(request.params.gameId, "gameId", 1, 128) as GameId;
    const body = requireRecord(request.body);
    const move = requireString(body.move, "move", 4, 5);
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) throw new ApiHttpError(400, "BAD_REQUEST", "move is invalid");
    const revision = requireInteger(body.revision, "revision", 0, Number.MAX_SAFE_INTEGER);
    const { game, revision: currentRevision } = await gameFor(userId, gameId);
    if (game.status !== "started") throw new ApiHttpError(409, "CONFLICT", "Game is not in progress");
    if (currentRevision !== revision) throw new ApiHttpError(409, "CONFLICT", "Game changed; reload before retrying");
    if (body.fen !== undefined && body.fen !== game.currentFen) throw new ApiHttpError(409, "CONFLICT", "Game position has changed");
    if (game.variant !== "standard") throw new ApiHttpError(400, "UNSUPPORTED_VARIANT", "Moves require standard chess");
    const color = game.whiteUserId === userId ? "white" : "black";
    if (new ChessRules(game.currentFen).state().turn !== color) throw new ApiHttpError(409, "CONFLICT", "It is the opponent's turn");
    return gameView(await workflows.platform(userId).makeMove(gameId, move, revision), userId);
  });

  app.post<{ Params: { gameId: string } }>("/v1/games/:gameId/actions", async (request) => {
    const userId = await requireUser(request, authenticate);
    const gameId = requireString(request.params.gameId, "gameId", 1, 128) as GameId;
    const { action, revision } = requireRecord(request.body);
    const { game } = await gameFor(userId, gameId);
    const platform = workflows.platform(userId);
    if (action === "cancel" && game.status === "created") {
      await platform.cancelChallenge(gameId, userId);
      pendingChallenges.delete(gameId);
      const sessionId = gameSessions.get(gameId)?.get(userId);
      if (sessionId !== undefined) {
        gameSync?.stop?.(sessionId, gameId);
        events.publish(sessionId, "game.completed", { gameId, result: game.result });
      }
      gameSessions.delete(gameId);
      return { ...gameView({ game, revision: 0 }, userId), status: "aborted" };
    }
    if (action !== "abort" && action !== "resign" && action !== "offer-draw" && action !== "accept-draw" && action !== "decline-draw") {
      throw new ApiHttpError(400, "BAD_REQUEST", "action is invalid");
    }
    if (game.status !== "started") throw new ApiHttpError(409, "CONFLICT", "Game is not in progress");
    const expected = requireInteger(revision, "revision", 0, Number.MAX_SAFE_INTEGER);
    if (action === "abort") {
      if (platform.abortGame === undefined) throw new ApiHttpError(503, "NOT_CONFIGURED", "Game abort is not configured");
      return gameView(await platform.abortGame(gameId, expected), userId);
    }
    const updated = action === "resign" ? await platform.resign(gameId, userId, expected)
      : action === "offer-draw" ? await platform.offerDraw(gameId, userId, expected)
      : await platform.respondToDraw(gameId, userId, action === "accept-draw", expected);
    return gameView(updated, userId);
  });

  app.post("/v1/reviews", async (request, reply) => {
    const userId = await requireUser(request, authenticate);
    const { gameId: id } = requireRecord(request.body);
    const gameId = requireString(id, "gameId", 1, 128) as GameId;
    const { game } = await gameFor(userId, gameId);
    if (game.status === "started" || game.status === "created") {
      throw new ApiHttpError(409, "NOT_COMPLETED", "Only completed games can be reviewed");
    }
    if (game.variant !== "standard") throw new ApiHttpError(400, "UNSUPPORTED_VARIANT", "Reviews require standard chess");
    return reply.code(202).send(await workflows.reviews(userId).startReview(gameId, userId));
  });

  app.get<{ Params: { jobId: string } }>("/v1/reviews/:jobId", async (request) => {
    const userId = await requireUser(request, authenticate);
    const jobId = requireString(request.params.jobId, "jobId", 1, 128) as JobId;
    const job = await workflows.reviews(userId).getJob(jobId, userId);
    if (request.query === null || typeof request.query !== "object" || !("variations" in request.query) || request.query.variations !== "true" ||
        job.status !== "succeeded" || job.result === undefined) return job;
    const lines = job.result.criticalMoments.map(reviewLine);
    return { ...job, lines };
  });

  app.post("/v1/puzzles", async (request, reply) => {
    const userId = await requireUser(request, authenticate);
    const { theme, rating, includeLegalMoves } = requireRecord(request.body ?? {});
    const { puzzleId } = await workflows.puzzles.createPuzzle({
      requestedBy: userId,
      ...(theme === undefined ? {} : { theme: requireString(theme, "theme", 1, 64).trim() }),
      ...(rating === undefined ? {} : { rating: requireInteger(rating, "rating", 400, 3500) })
    });
    const puzzle = await workflows.puzzles.getPuzzle(puzzleId);
    return reply.code(201).send(includeLegalMoves === true
      ? { ...puzzle, legalMoves: new ChessRules(puzzle.initialFen).legalMoves().map(({ uci }) => uci) } : puzzle);
  });

  app.get("/v1/puzzles/profile", async (request) =>
    workflows.puzzles.trainingProfile(await requireUser(request, authenticate))
  );

  app.post<{ Params: { puzzleId: string } }>("/v1/puzzles/:puzzleId/hints", async (request) => {
    const userId = await requireUser(request, authenticate);
    const puzzleId = requireString(request.params.puzzleId, "puzzleId", 1, 128) as PuzzleId;
    const { level } = requireRecord(request.body);
    if (level !== 1 && level !== 2 && level !== 3) throw new ApiHttpError(400, "BAD_REQUEST", "level is invalid");
    return { hint: workflows.puzzles.getHint(userId, puzzleId, level) };
  });
}

function gameView({ game, revision }: VersionedGame, userId: UserId) {
  const { id, mode, variant, status, result, currentFen, moves, clock } = game;
  const orientation = game.blackUserId === userId ? "black" : "white";
  const opponent = orientation === "white" ? game.blackUsername : game.whiteUsername;
  return {
    id, mode, variant, status, result, fen: currentFen, moves, revision,
    orientation,
    ...(opponent === undefined ? {} : { opponent }),
    ...(clock === undefined ? {} : { clock }),
    ...(variant === "standard" && status === "started"
      ? { legalMoves: new ChessRules(currentFen).legalMoves().map(({ uci }) => uci) } : {})
  };
}
