import { setImmediate } from "node:timers/promises";
import { STANDARD_START_FEN, standardPgnMoves, type ChessMove, type Color } from "@chess-agent/chess-domain";
import { ApiHttpError } from "./http.js";

export interface StrengthGame {
  readonly id: string;
  readonly url: string;
  readonly opponent: string;
  readonly color: Color;
  readonly result: "win" | "draw" | "loss";
  readonly playedAt: string;
  readonly moves: readonly ChessMove[];
}

type Candidate = Omit<StrengthGame, "moves" | "playedAt"> & { timestamp: number; pgn: string };
type ReadPage = (url: string) => Promise<string>;
const limit = 50;

export async function loadStrengthGames(
  provider: "lichess" | "chesscom", username: string, signal: AbortSignal, fetcher: typeof fetch = fetch
): Promise<StrengthGame[]> {
  const lichess = provider === "lichess";
  const platform = lichess ? "Lichess" : "Chess.com";
  const player = username.trim().toLowerCase();
  const timeout = AbortSignal.timeout(60_000);
  const deadline = AbortSignal.any([signal, timeout]);
  const read: ReadPage = async (url) => {
    deadline.throwIfAborted();
    const response = await fetcher(url, {
      headers: {
        accept: lichess ? "application/x-ndjson" : "application/json",
        "user-agent": "Chess Agent (public game history)"
      },
      redirect: "error", signal: deadline
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) {
        throw new ApiHttpError(404, "NOT_FOUND", `未找到 ${platform} 用户或公开棋谱，请核对用户名。`);
      }
      if (response.status === 429) {
        throw new ApiHttpError(429, "RATE_LIMITED", `${platform} 请求过于频繁，请至少等待一分钟再试。`);
      }
      throw new Error("Game history unavailable");
    }
    return boundedText(response, lichess ? 2_000_000 : 24_000_000);
  };

  try {
    const games = new Map<string, StrengthGame>();
    const pages = lichess ? lichessPages(player, read) : chessComPages(player, read);
    for await (const page of pages) {
      for (const { timestamp, pgn, ...game } of page.sort((a, b) => b.timestamp - a.timestamp)) {
        if (games.has(game.id) || pgn.length > 65_536 || /\*\s*$/u.test(pgn)) continue;
        // PGN replay is CPU-bound. Leave room for live games between replays.
        await setImmediate();
        deadline.throwIfAborted();
        let moves: ChessMove[];
        try { moves = standardPgnMoves(pgn); }
        catch { continue; }
        if (game.color === "black" && moves.length < 2) continue;
        games.set(game.id, { ...game, playedAt: new Date(timestamp).toISOString(), moves });
        if (games.size === limit) return [...games.values()];
      }
    }
    return [...games.values()];
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ApiHttpError) throw error;
    if (timeout.aborted) throw new ApiHttpError(504, "TIMEOUT", `读取 ${platform} 棋谱超时，请稍后重试。`);
    throw new ApiHttpError(503, "PROVIDER_UNAVAILABLE", `暂时无法读取 ${platform} 棋谱，请稍后重试。`);
  }
}

async function boundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing history response");
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    maxBytes -= value.byteLength;
    if (maxBytes < 0) {
      await reader.cancel();
      throw new Error("Oversized history response");
    }
    text += decoder.decode(value, { stream: true });
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validTime(ms: unknown): ms is number {
  return typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0 && ms <= 8.64e15;
}

async function* lichessPages(username: string, read: ReadPage) {
  const url = new URL(`https://lichess.org/api/games/user/${encodeURIComponent(username)}`);
  url.search = new URLSearchParams({
    max: String(limit), moves: "true", ongoing: "false", finished: "true", sort: "dateDesc",
    perfType: "ultraBullet,bullet,blitz,rapid,classical,correspondence"
  }).toString();
  let until = Infinity;
  for (;;) {
    const lines = (await read(url.href)).split(/\r?\n/u).filter((line) => line.trim());
    const page: Candidate[] = [];
    let oldest = Infinity;
    for (const line of lines) {
      let row: unknown;
      try { row = JSON.parse(line); }
      catch { continue; }
      if (!record(row)) continue;
      const timestamp = row.createdAt ?? row.lastMoveAt;
      if (!validTime(timestamp)) continue;
      oldest = Math.min(oldest, timestamp);
      const game = lichessGame(row, username, timestamp);
      if (game) page.push(game);
    }
    if (lines.length && !Number.isFinite(oldest)) throw new Error("Malformed game export");
    yield page;
    if (lines.length < limit || oldest > until) return;
    until = oldest - 1;
    url.searchParams.set("until", String(until));
  }
}

function lichessName(player: unknown) {
  if (!record(player)) return undefined;
  if (typeof player.aiLevel === "number") return `Stockfish ${player.aiLevel}`;
  if (!record(player.user)) return undefined;
  const name = player.user.name ?? player.user.id;
  return typeof name === "string" ? name : undefined;
}

function playerColor(username: string, white: string | undefined, black: string | undefined): Color | undefined {
  const isWhite = white?.toLowerCase() === username;
  const isBlack = black?.toLowerCase() === username;
  if (isWhite === isBlack) return undefined;
  return isWhite ? "white" : "black";
}

function lichessGame(row: Record<string, unknown>, username: string, timestamp: number): Candidate | undefined {
  if (row.variant !== "standard" || (row.initialFen && row.initialFen !== "startpos" && row.initialFen !== STANDARD_START_FEN) ||
      typeof row.id !== "string" || !/^[a-zA-Z0-9]{8}$/u.test(row.id) || !record(row.players) ||
      typeof row.moves !== "string" || typeof row.status !== "string" ||
      !["mate", "resign", "stalemate", "timeout", "draw", "outoftime", "insufficientMaterialClaim"].includes(row.status)) return;
  const white = lichessName(row.players.white);
  const black = lichessName(row.players.black);
  const color = playerColor(username, white, black);
  if (!color) return;
  const winner = row.winner;
  if (winner !== "white" && winner !== "black" && (winner != null || ["mate", "resign"].includes(row.status))) return;
  if (winner && ["draw", "stalemate"].includes(row.status)) return;
  return {
    id: row.id, url: `https://lichess.org/${row.id}`, timestamp, pgn: row.moves, color,
    opponent: (color === "white" ? black : white) ?? "匿名棋手",
    result: !winner ? "draw" : winner === color ? "win" : "loss"
  };
}

async function* chessComPages(username: string, read: ReadPage) {
  const base = `https://api.chess.com/pub/player/${encodeURIComponent(username)}/games/`;
  const index: unknown = JSON.parse(await read(base + "archives"));
  if (!record(index) || !Array.isArray(index.archives)) throw new Error("Malformed archive index");
  // Only use the date from exact matches, never follow arbitrary URLs from upstream.
  const months = new Set<string>();
  for (const url of index.archives) {
    if (typeof url !== "string" || !url.toLowerCase().startsWith(base)) continue;
    const month = url.slice(base.length);
    if (/^\d{4}\/(?:0[1-9]|1[0-2])$/u.test(month)) months.add(month);
  }
  for (const month of [...months].sort().reverse()) {
    const archive: unknown = JSON.parse(await read(base + month));
    if (!record(archive) || !Array.isArray(archive.games)) throw new Error("Malformed monthly archive");
    const page: Candidate[] = [];
    for (const row of archive.games) {
      const game = chessComGame(row, username);
      if (game) page.push(game);
    }
    yield page;
  }
}

const draws = new Set(["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"]);
const defeats = new Set(["checkmated", "timeout", "resigned", "lose", "abandoned"]);

function chessComGame(row: unknown, username: string): Candidate | undefined {
  if (!record(row) || row.rules !== "chess" || (row.initial_setup && row.initial_setup !== STANDARD_START_FEN) ||
      !record(row.white) || !record(row.black) || typeof row.pgn !== "string" ||
      typeof row.end_time !== "number" || !validTime(row.end_time * 1000) || typeof row.url !== "string") return;
  const link = /^https:\/\/(?:www\.)?chess\.com\/(?:game\/(live|daily)|(live|daily)\/game)\/(\d+)\/?$/u.exec(row.url);
  if (!link) return;
  const id = `${link[1] ?? link[2]}/${link[3]}`;
  const { white, black } = row;
  if (typeof white.username !== "string" || typeof black.username !== "string" ||
      typeof white.result !== "string" || typeof black.result !== "string") return;
  const color = playerColor(username, white.username, black.username);
  if (!color) return;
  const winner = white.result === "win" && defeats.has(black.result) ? "white"
    : black.result === "win" && defeats.has(white.result) ? "black" : undefined;
  if (!winner && !(draws.has(white.result) && draws.has(black.result))) return;
  return {
    id, url: `https://www.chess.com/game/${id}`, timestamp: row.end_time * 1000, pgn: row.pgn, color,
    opponent: color === "white" ? black.username : white.username,
    result: !winner ? "draw" : winner === color ? "win" : "loss"
  };
}
