import { describe, expect, it } from "vitest";
import { AgentToolExecutor, MemoryAuditSink, TOOL_DESCRIPTORS, type ToolContext } from "@chess-agent/agent-tools";
import { InMemoryChessPlatform } from "@chess-agent/platform-adapter";
import type { JobId, PuzzleId, SessionId, UserId } from "@chess-agent/shared-types";
import { createLangChainTools } from "./langchain.js";

const userId = "langchain_user" as UserId;

describe("LangChain agent adapter", () => {
  it("exposes chess tools as LangChain tools", async () => {
    const tools = createLangChainTools(executor());

    expect(tools.map((candidate) => candidate.name)).toEqual(TOOL_DESCRIPTORS.map((descriptor) => descriptor.name));
    const listRecentGames = tools.find((candidate) => candidate.name === "list_recent_games");
    await expect(listRecentGames?.invoke({ limit: 1 })).resolves.toContain("\"ok\":true");
  });

  it("keeps fair-play guardrails inside LangChain tool execution", async () => {
    const platform = new InMemoryChessPlatform();
    const game = await platform.createGame({ requesterUserId: userId, mode: "human", color: "white" }, "langchain-game");
    const tools = createLangChainTools(executor(platform, { id: "langchain_session" as SessionId, mode: "playing", activeGameId: game.game.id }));
    const createPuzzle = tools.find((candidate) => candidate.name === "create_puzzle");

    await expect(createPuzzle?.invoke({})).resolves.toContain("\"FORBIDDEN\"");
  });
});

function executor(
  platform = new InMemoryChessPlatform(),
  session: ToolContext["session"] = { id: "langchain_session" as SessionId, mode: "idle" }
): AgentToolExecutor {
  return new AgentToolExecutor({
    requestId: "langchain_request",
    userId,
    session,
    platform,
    reviews: { startReview: async () => ({ jobId: "job" as JobId }), getJob: async () => ({ status: "succeeded" }) },
    puzzles: {
      createPuzzle: async () => ({ puzzleId: "puzzle" as PuzzleId }),
      getPuzzle: async (id) => ({ id }),
      submitMove: async () => ({ correct: true }),
      getHint: () => "hint"
    },
    audit: new MemoryAuditSink()
  });
}
