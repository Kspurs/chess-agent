import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { completedPgn, type ChessMove, type Color } from "@chess-agent/chess-domain";
import type { ImportedReview } from "@chess-agent/review";
import type { GameId, UserId } from "@chess-agent/shared-types";
import { ApiHttpError, requireRecord, requireUser, type Authenticator } from "./http.js";
import { loadStrengthGames, type StrengthGame } from "./strength-history.js";
import type { ProductWorkflows } from "./workflows.js";

function username(value: unknown) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.trim())) {
    throw new ApiHttpError(400, "BAD_REQUEST", "请输入有效的 Chess.com 用户名。");
  }
  return value.trim().toLowerCase();
}

function sourceGame(moves: readonly ChessMove[], color: Color, result: ImportedReview["result"],
  white: string, black: string, archive?: { username: string; game: StrengthGame }) {
  const input: ImportedReview = {
    ...(archive ? { source: "chesscom", username: archive.username } as const : { source: "pgn" } as const),
    color, result, moves: moves.map(m => m.san)
  };
  const digest = createHash("sha256").update(JSON.stringify([archive?.game.id, input])).digest("hex").slice(0, 32);
  const id = (input.source + "-" + digest) as GameId;
  const san = moves.map(({ san }, i) => i % 2 ? san : (i / 2 + 1) + ". " + san).join(" ");
  const view = {
    id, orientation: color, result, status: "finished", mode: "human", variant: "standard",
    fen: moves.at(-1)!.fenAfter, revision: moves.length, moves: moves.map(({ uci, san }) => ({ uci, san })),
    imported: { source: input.source, white, black, pgn: san + " " + result,
      ...(archive ? { username: archive.username, playedAt: archive.game.playedAt } : {}) }
  };
  return { view, input };
}

function fromArchive(player: string, game: StrengthGame) {
  const { moves, color, opponent } = game;
  const result = game.result === "draw" ? "1/2-1/2" : (game.result === "win") === (color === "white") ? "1-0" : "0-1";
  return sourceGame(moves, color, result, color === "white" ? player : opponent, color === "black" ? player : opponent,
    { username: player, game });
}

function fromPgn({ pgn, color }: Record<string, unknown>) {
  if (color !== "white" && color !== "black") throw new ApiHttpError(400, "BAD_REQUEST", "请选择复盘视角。");
  if (typeof pgn !== "string" || !pgn.trim() || Buffer.byteLength(pgn) > 65536) {
    throw new ApiHttpError(400, "BAD_REQUEST", "请提供一盘不超过 64 KB 的 PGN 棋谱。");
  }
  try {
    const { moves, result, white, black } = completedPgn(pgn);
    return sourceGame(moves, color, result, white && white !== "?" ? white.slice(0, 64) : "白方",
      black && black !== "?" ? black.slice(0, 64) : "黑方");
  } catch {
    throw new ApiHttpError(400, "BAD_REQUEST", "请导入一盘从标准起始局面开始、已结束且有明确赛果的合法 PGN。");
  }
}

export function registerReviewImports(
  app: FastifyInstance, authenticate: Authenticator, workflows: ProductWorkflows,
  checkPlay: (user: UserId) => Promise<void>, take: (user: UserId) => boolean, load = loadStrengthGames
) {
  // Cache only public records. PGN uploads never enter the shared cache.
  const cache = new Map<string, { expires: number; games: ReturnType<typeof fromArchive>[] }>();
  const pending = new Map<string, Promise<ReturnType<typeof fromArchive>[]>>();
  async function archive(player: string) {
    const hit = cache.get(player);
    if (hit && hit.expires > Date.now()) return hit.games;
    const running = pending.get(player);
    if (running) return running;
    if (pending.size >= 3) throw new ApiHttpError(429, "RATE_LIMITED", "棋谱读取繁忙，请稍后重试。");
    const task = load("chesscom", player, AbortSignal.timeout(65000)).then(rows => {
      const games = rows.map(game => fromArchive(player, game));
      cache.delete(player);
      if (cache.size >= 12) cache.delete(cache.keys().next().value!);
      cache.set(player, { expires: Date.now() + 120000, games });
      return games;
    });
    pending.set(player, task);
    try { return await task; } finally { pending.delete(player); }
  }

  app.post<{ Params: { action: string } }>("/v1/review-imports/:action", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const owner = await requireUser(request, authenticate);
    if (!take(owner)) throw new ApiHttpError(429, "RATE_LIMITED", "操作过于频繁，请稍后重试。");
    const body = requireRecord(request.body);
    const action = request.params.action;
    if (action === "chesscom") return { items: (await archive(username(body.username))).map(g => g.view) };
    if (action === "pgn") return fromPgn(body).view;
    if (action !== "start") throw new ApiHttpError(404, "NOT_FOUND", "未知的导入操作。");
    await checkPlay(owner);
    const entry = body.source === "chesscom"
      ? (await archive(username(body.username))).find(g => g.view.id === body.id)
      : body.source === "pgn" ? fromPgn(body) : undefined;
    if (!entry || entry.view.id !== body.id) throw new ApiHttpError(400, "BAD_REQUEST", "找不到该棋局，请重新载入。");
    return reply.code(202).send(await workflows.reviews(owner).startReview(entry.view.id, owner, entry.input));
  });
}
