import { describe, expect, it } from "vitest";
import { AgentRuntimeError, type AgentRunResult } from "@chess-agent/agent-runtime";
import type { UserId } from "@chess-agent/shared-types";
import { createApi } from "./index.js";

const result: AgentRunResult = {
  message: "Your game is ready.",
  actions: [{ type: "open_game", resourceId: "game_1" }],
  steps: 1,
  usage: { inputTokens: 1, outputTokens: 1 },
  messages: []
};

describe("API", () => {
  it("reports model usage and timeouts without logging private chat data", async () => {
    const logs: string[] = [];
    const app = createApi({
      authenticate: { authenticate: async () => "alice" as UserId },
      agent: { run: async ({ message }) => {
        if (message === "private question") throw new AgentRuntimeError("TIMEOUT", "private provider error");
        return result;
      } },
      log: (line) => logs.push(line)
    });
    try {
      const send = (message: string) => app.inject({ method: "POST", url: "/v1/agent/runs",
        payload: { sessionId: "private session", message } });
      expect((await send("private chat")).statusCode).toBe(200);
      const response = await send("private question");
      expect(response.statusCode).toBe(504);
      expect(response.json().error.code).toBe("TIMEOUT");
      expect(response.body).not.toContain("private");
      expect(logs.join(" ")).not.toContain("private");
      expect(logs).toContainEqual(expect.stringContaining("steps=1 inputTokens=1 outputTokens=1"));
      expect(logs).toContainEqual(expect.stringMatching(/failed request=.* mode=chat durationMs=\d+ code=TIMEOUT/));
    } finally { await app.close(); }
  });

  it("reports health and requires authentication", async () => {
    const app = createApi({
      authenticate: { authenticate: async () => undefined },
      agent: { run: async () => result }
    });
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    const response = await app.inject({ method: "POST", url: "/v1/agent/runs", payload: { message: "hello" } });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("creates a secure local browser session and reports connection status", async () => {
    const userId = "user_1" as UserId;
    const app = createApi({
      authenticate: { authenticate: async (header) => header === "Bearer local-secret" ? userId : undefined },
      agent: { run: async () => result },
      localSessionToken: "local-secret",
      connectionStatus: async () => ({ lichessConnected: true, username: "Alice" })
    });
    const login = await app.inject({ method: "POST", url: "/v1/local/session" });
    expect(login.headers["set-cookie"]).toContain("HttpOnly");
    expect(login.headers["set-cookie"]).toContain("SameSite=Lax");
    const status = await app.inject({ method: "GET", url: "/v1/connection", headers: { cookie: "chess_agent_session=local-secret" } });
    expect(status.json()).toEqual({ lichessConnected: true, username: "Alice" });
    await app.close();
  });

  it("analyzes a displayed position with Stockfish", async () => {
    const app = createApi({
      authenticate: { authenticate: async () => "user_1" as UserId },
      agent: { run: async () => result },
      positionAnalyzer: {
        analyze: async (fen) => ({
          fen,
          perspective: "white",
          score: { type: "centipawn", value: 32 },
          bestMove: "e2e4",
          bestLine: ["e2e4", "e7e5"],
          depth: 18
        })
      }
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/analysis/position",
      headers: { authorization: "token" },
      payload: { fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ bestMove: "e2e4", score: { value: 32 }, depth: 18 });
    await app.close();
  });

  it("submits an interactive board move to the active puzzle", async () => {
    const submitted: Array<{ userId: string; puzzleId: string; move: string }> = [];
    const app = createApi({
      authenticate: { authenticate: async () => "user_1" as UserId },
      agent: { run: async () => result },
      puzzleMoves: {
        submitMove: async (userId, puzzleId, move) => {
          submitted.push({ userId, puzzleId, move });
          return {
            correct: true,
            complete: true,
            fen: "8/8/8/8/8/8/1K6/7k b - - 1 1",
            message: "Puzzle solved."
          };
        }
      }
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/puzzles/puzzle_1/moves",
      headers: { authorization: "token" },
      payload: { move: "a1b2" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ correct: true, complete: true, message: "Puzzle solved." });
    expect(submitted).toEqual([{ userId: "user_1", puzzleId: "puzzle_1", move: "a1b2" }]);
    await app.close();
  });

  it("runs the agent and records replayable session events", async () => {
    const userId = "user_1" as UserId;
    const app = createApi({
      authenticate: { authenticate: async (header) => header === "Bearer app-token" ? userId : undefined },
      agent: { run: async () => result }
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/agent/runs",
      headers: { authorization: "Bearer app-token" },
      payload: { sessionId: "session_1", message: "Start a game" }
    });
    expect(response.statusCode).toBe(200);
    const snapshot = await app.inject({
      method: "GET",
      url: "/v1/sessions/session_1/events/snapshot?after=0",
      headers: { authorization: "Bearer app-token" }
    });
    expect(snapshot.json().events.map((event: { type: string }) => event.type)).toEqual([
      "agent.message.delta",
      "agent.message.completed",
      "ui.open_panel"
    ]);
    await app.close();
  });

  it("enforces session ownership and per-user rate limits", async () => {
    const app = createApi({
      authenticate: { authenticate: async (header) => header?.endsWith("a") ? "user_a" as UserId : "user_b" as UserId },
      agent: { run: async () => result },
      rateLimitPerMinute: 1
    });
    const first = await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "a" }, payload: { sessionId: "private", message: "hello" } });
    expect(first.statusCode).toBe(200);
    const limited = await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "a" }, payload: { message: "again" } });
    expect(limited.statusCode).toBe(429);
    const other = await app.inject({ method: "GET", url: "/v1/sessions/private/events/snapshot", headers: { authorization: "b" } });
    expect(other.statusCode).toBe(404);
    await app.close();
  });

  it("publishes completed review artifacts for the learning UI", async () => {
    const reviewResult: AgentRunResult = {
      ...result,
      messages: [
        { role: "assistant", content: "", toolCalls: [{ id: "call_1", name: "get_review", arguments: { reviewId: "job_1" } }] },
        {
          role: "tool",
          toolCallId: "call_1",
          name: "get_review",
          content: JSON.stringify({
            ok: true,
            value: {
              id: "job_1",
              status: "succeeded",
              result: {
                id: "review_1",
                gameId: "game_1",
                criticalMoments: [{
                  ply: 12,
                  fenBefore: "8/8/8/8/8/8/8/K6k w - - 0 1",
                  playedMove: "a1a2",
                  bestMove: "a1b1",
                  lossCentipawns: 140,
                  classification: "mistake",
                  themes: ["king safety"],
                  bestLine: ["a1b1"]
                }],
                positions: [{
                  ply: 0,
                  fen: "8/8/8/8/8/8/8/K6k w - - 0 1",
                  perspective: "white",
                  score: { type: "centipawn", value: 80 },
                  bestMove: "a1b1",
                  bestLine: ["a1b1"],
                  depth: 18
                }]
              }
            }
          })
        }
      ]
    };
    const app = createApi({
      authenticate: { authenticate: async () => "user_1" as UserId },
      agent: { run: async () => reviewResult }
    });
    await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "token" }, payload: { sessionId: "review", message: "Review it" } });
    const snapshot = await app.inject({ method: "GET", url: "/v1/sessions/review/events/snapshot", headers: { authorization: "token" } });
    const completed = snapshot.json().events.find((event: { type: string }) => event.type === "review.completed");
    expect(completed.payload).toMatchObject({ reviewId: "review_1", gameId: "game_1" });
    expect(completed.payload.criticalMoments[0]).toMatchObject({ ply: 12, classification: "mistake" });
    expect(completed.payload.positions[0]).toMatchObject({ ply: 0, bestMove: "a1b1", score: { value: 80 } });
    await app.close();
  });

  it("starts live synchronization for active games returned by tools", async () => {
    const watched: string[] = [];
    let closed = false;
    const gameResult: AgentRunResult = {
      ...result,
      messages: [{
        role: "tool",
        toolCallId: "call_game",
        name: "get_game",
        content: JSON.stringify({ ok: true, value: { game: { id: "game_live", status: "started", currentFen: "8/8/8/8/8/8/8/K6k w - - 0 1", moves: [] } } })
      }]
    };
    const app = createApi({
      authenticate: { authenticate: async () => "user_1" as UserId },
      agent: { run: async () => gameResult },
      gameSync: {
        watch: (_userId, _sessionId, gameId) => watched.push(gameId),
        close: async () => { closed = true; }
      }
    });
    await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "token" }, payload: { message: "show game" } });
    expect(watched).toEqual(["game_live"]);
    await app.close();
    expect(closed).toBe(true);
  });

  it("publishes the board position when recent games are listed", async () => {
    const recentGames: AgentRunResult = {
      ...result,
      messages: [{
        role: "tool",
        toolCallId: "call_recent",
        name: "list_recent_games",
        content: JSON.stringify({
          ok: true,
          value: {
            items: [{
              game: {
                id: "game_previous",
                status: "finished",
                currentFen: "8/8/8/8/8/8/8/K6k w - - 0 1",
                moves: [{ san: "Kh2", uci: "a1a2" }]
              }
            }]
          }
        })
      }]
    };
    const app = createApi({
      authenticate: { authenticate: async () => "user_1" as UserId },
      agent: { run: async () => recentGames }
    });
    await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "token" }, payload: { sessionId: "recent", message: "show my previous game" } });
    const snapshot = await app.inject({ method: "GET", url: "/v1/sessions/recent/events/snapshot", headers: { authorization: "token" } });
    const board = snapshot.json().events.find((event: { type: string }) => event.type === "board.position_changed");
    expect(board.payload).toMatchObject({ gameId: "game_previous", fen: "8/8/8/8/8/8/8/K6k w - - 0 1", status: "finished" });
    await app.close();
  });

  it("starts automatic progress monitoring for review jobs", async () => {
    const watched: string[] = [];
    const reviewStarted: AgentRunResult = {
      ...result,
      messages: [{
        role: "tool",
        toolCallId: "review_call",
        name: "review_game",
        content: JSON.stringify({ ok: true, value: { jobId: "review_job_1" } })
      }]
    };
    const app = createApi({
      authenticate: { authenticate: async () => "user_1" as UserId },
      agent: {
        run: async () => reviewStarted,
        watchReview: (_userId, _sessionId, jobId) => watched.push(jobId)
      }
    });
    await app.inject({ method: "POST", url: "/v1/agent/runs", headers: { authorization: "token" }, payload: { message: "review" } });
    expect(watched).toEqual(["review_job_1"]);
    await app.close();
  });
});
