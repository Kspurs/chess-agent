import { describe, expect, it, vi } from "vitest";
import { STANDARD_START_FEN } from "@chess-agent/chess-domain";
import { loadStrengthGames } from "./strength-history.js";

const start = Date.UTC(2026, 8, 1);
const signal = new AbortController().signal;
const alice = { user: { name: "Alice" } };
const bob = { user: { id: "bob" } };

function lichess(sequence: number) {
  return {
    id: String(sequence).padStart(8, "0"), createdAt: start + sequence, variant: "standard",
    players: { white: alice, black: bob }, status: "resign", winner: "black", moves: "d4 d5 c4 e6"
  };
}

function ndjson(rows: unknown[]) {
  return new Response(rows.map((item) => JSON.stringify(item)).join("\r\n") + "\n");
}

const base = "https://api.chess.com/pub/player/alice/games/";
function chessCom(sequence: number) {
  return {
    url: `https://www.chess.com/game/live/${sequence}`, end_time: start / 1000 + sequence, rules: "chess",
    white: { username: "Bob", result: "resigned" }, black: { username: "ALICE", result: "win" },
    pgn: '[Event "Live Chess"]\n[Result "0-1"]\n\n1. e4 {[%clk 0:05:00]} 1... c5 2. Nf3 0-1\n'
  };
}

describe("recent games for strength analysis", () => {
  it("requests finished Lichess games and replays SAN from both sides in descending order", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => ndjson([
      lichess(1), { ...lichess(4), status: "draw", winner: undefined },
      { ...lichess(3), players: { white: bob, black: alice } },
      { ...lichess(2), players: { white: alice, black: { aiLevel: 4 } }, winner: "white" },
      lichess(2), null, { ...lichess(5), variant: "chess960" }, { ...lichess(6), status: "started" },
      { ...lichess(7), status: "aborted" }, { ...lichess(8), moves: "d4 d3" },
      { ...lichess(9), initialFen: "8/P6k/8/8/8/8/7K/8 w - - 0 1" },
      { ...lichess(10), players: { white: bob, black: {} } },
      { ...lichess(11), players: { white: bob, black: alice }, moves: "e4" },
      { ...lichess(12), id: "../badid" }, { ...lichess(13), winner: undefined },
      { ...lichess(14), players: { white: alice, black: alice } }, { ...lichess(15), status: "draw" }
    ]));
    const games = await loadStrengthGames("lichess", " ALICE ", signal, fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    const [target, init] = fetcher.mock.calls[0]!;
    const url = new URL(String(target));
    expect(url.origin + url.pathname).toBe("https://lichess.org/api/games/user/alice");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ max: "50", moves: "true", ongoing: "false", finished: "true" });
    expect(init).toMatchObject({ redirect: "error", headers: { accept: "application/x-ndjson" } });
    expect(games).toMatchObject([
      { id: "00000004", color: "white", result: "draw", playedAt: new Date(start + 4).toISOString() },
      { id: "00000003", color: "black", result: "win", opponent: "bob" },
      { id: "00000002", color: "white", result: "win", opponent: "Stockfish 4" },
      { id: "00000001", url: "https://lichess.org/00000001", result: "loss" }
    ]);
    expect(games[0]?.moves.map(({ uci }) => uci)).toEqual(["d2d4", "d7d5", "c2c4", "e7e6"]);
  });

  it("fills holes from earlier Lichess exports and stops after 50 distinct eligible games", async () => {
    const rows = Array.from({ length: 49 }, (_, i) => lichess(100 - i));
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ndjson([...rows, { ...lichess(51), status: "aborted" }]))
      .mockResolvedValueOnce(ndjson([lichess(49), lichess(50)]));
    const games = await loadStrengthGames("lichess", "alice", signal, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetcher.mock.calls[1]![0])).searchParams.get("until")).toBe(String(start + 50));
    expect(games).toHaveLength(50);
    expect(games.at(-1)?.id).toBe("00000050");
  });

  it("reads only the player's Chess.com monthly archives, newest first, replaying annotated PGNs", async () => {
    const month = base + "2026/09";
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ archives: [
        base + "2026/07", month, month, base + "2026/08", base + "2026/13",
        "https://example.org/2026/12", base + "2026/12?host=example", base.replace("alice", "bob") + "2026/12"
      ] }))
      .mockResolvedValueOnce(Response.json({ games: [
        chessCom(1), { ...chessCom(3), rules: "crazyhouse" },
        { ...chessCom(4), initial_setup: "8/P6k/8/8/8/8/7K/8 w - - 0 1" },
        { ...chessCom(5), url: "https://example.org/game/live/5" }, { ...chessCom(6), pgn: "1. e4 *" },
        { ...chessCom(7), white: { username: "Bob", result: "win" } },
        { ...chessCom(8), black: { username: "Carol", result: "win" } },
        { ...chessCom(2), url: "https://www.chess.com/daily/game/2", initial_setup: STANDARD_START_FEN,
          white: { username: "Alice", result: "agreed" }, black: { username: "Bob", result: "agreed" },
          pgn: "1. d4 Nf6 1/2-1/2" }
      ] }))
      .mockResolvedValueOnce(Response.json({ games: [chessCom(1), ...Array.from({ length: 50 }, (_, i) => ({
        ...chessCom(i + 100), end_time: start / 1000 - 50 + i
      }))] }));
    const games = await loadStrengthGames("chesscom", "Alice", signal, fetcher);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([base + "archives", month, base + "2026/08"]);
    expect(games).toHaveLength(50);
    expect(games[0]).toMatchObject({ id: "daily/2", color: "white", result: "draw", url: "https://www.chess.com/game/daily/2" });
    expect(games[1]).toMatchObject({
      id: "live/1", opponent: "Bob", color: "black", result: "win", playedAt: new Date(start + 1000).toISOString()
    });
    expect(games[1]?.moves.map(({ san }) => san)).toEqual(["e4", "c5", "Nf3"]);
    expect(games.at(-1)?.id).toBe("live/102");
  });

  it("handles empty histories and sparse monthly archives without padding", async () => {
    expect(await loadStrengthGames("lichess", "alice", signal, async () => ndjson([]))).toEqual([]);
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ archives: [base + "2026/09", base + "2023/11"] }))
      .mockResolvedValueOnce(Response.json({ games: [] }))
      .mockResolvedValueOnce(Response.json({ games: [chessCom(1)] }));
    expect(await loadStrengthGames("chesscom", "alice", signal, fetcher)).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it.each([[404, "NOT_FOUND"], [410, "NOT_FOUND"], [429, "RATE_LIMITED"], [500, "PROVIDER_UNAVAILABLE"]] as const)(
    "reports upstream HTTP %i without exposing provider responses", async (status, code) => {
      const request = loadStrengthGames("chesscom", "Alice", signal, async () => new Response("private", { status }));
      await expect(request).rejects.toMatchObject({ code, message: expect.not.stringContaining("private") });
    }
  );

  it("distinguishes malformed responses and caller cancellation from empty histories", async () => {
    for (const provider of ["lichess", "chesscom"] as const) {
      await expect(loadStrengthGames(provider, "alice", signal, async () => new Response("<html>")))
        .rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
      const fetcher = vi.fn<typeof fetch>();
      await expect(loadStrengthGames(provider, "alice", AbortSignal.abort(), fetcher)).rejects.toMatchObject({ name: "AbortError" });
      expect(fetcher).not.toHaveBeenCalled();
    }
  });
});
