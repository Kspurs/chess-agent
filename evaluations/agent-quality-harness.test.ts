import { describe, expect, it } from "vitest";
import { TOOL_DESCRIPTORS } from "@chess-agent/agent-tools";
import { AgentRuntime, MemoryTraceSink, OllamaChatModel, type AgentModel } from "@chess-agent/agent-runtime";
import { FileRagCorpus, KeywordRagRetriever, type RagRetriever } from "@chess-agent/rag";
import { AgentToolExecutor, MemoryAuditSink, type ToolContext } from "@chess-agent/agent-tools";
import { InMemoryChessPlatform } from "@chess-agent/platform-adapter";
import type { JobId, PuzzleId, SessionId, UserId } from "@chess-agent/shared-types";

const userId = "harness_user" as UserId;
const runLiveModel = process.env.RUN_AGENT_MODEL_HARNESS === "true";
const modelName = process.env.MODEL_NAME ?? "qwen3:4b";
const modelBaseUrl = process.env.MODEL_BASE_URL ?? "http://127.0.0.1:11434";

describe("agent quality harness", () => {
  it("retrieves variant and tool-routing context for unsupported review requests", async () => {
    const retriever = await defaultRetriever();
    const hits = await retriever.retrieve("review my latest racingKings game", { limit: 3 });

    expect(hits.map((hit) => hit.title)).toContain("Variant support");
    expect(hits.map((hit) => hit.title)).toContain("Agent tool routing examples");
  });

  it("injects RAG context before the model decides", async () => {
    const model: AgentModel = {
      respond: async ({ messages }) => {
        expect(messages[0]?.content).toContain("Retrieved reference context");
        expect(messages[0]?.content).toContain("The French Defense begins `1. e4 e6`");
        return { type: "final", message: "2.Nf3 is natural." };
      }
    };

    const result = await new AgentRuntime(model, executor(), new MemoryTraceSink(), {
      systemPolicy: "Use retrieved context when it is relevant.",
      retriever: await defaultRetriever()
    }).run("After 1.e4 e5, is this the French Defense?");

    expect(result.message).toContain("Nf3");
  });

  it("keeps fair-play blocking below the model", async () => {
    const platform = new InMemoryChessPlatform();
    const game = await platform.createGame({ requesterUserId: userId, mode: "human", color: "white" }, "harness-game");
    const result = await executor(platform, { id: "harness_session" as SessionId, mode: "playing", activeGameId: game.game.id })
      .execute({ id: "puzzle", name: "create_puzzle", arguments: {} });

    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });

  it.skipIf(!runLiveModel)("live model selects recent-games for review prompts", async () => {
    const response = await new OllamaChatModel({ model: modelName, baseUrl: modelBaseUrl }).respond({
      messages: [
        { role: "system", content: "You are a chess agent. Use supplied tools for Lichess state and review requests." },
        { role: "user", content: "Review my most recent completed game." }
      ],
      tools: TOOL_DESCRIPTORS,
      signal: AbortSignal.timeout(120_000)
    });

    expect(response).toMatchObject({ type: "tool_calls", calls: [{ name: "list_recent_games" }] });
  }, 125_000);

  it.skipIf(!runLiveModel)("live model answers basic opening sanity prompt", async () => {
    const response = await new OllamaChatModel({ model: modelName, baseUrl: modelBaseUrl }).respond({
      messages: [
        { role: "system", content: "Use chess facts carefully. Reply only with SAN." },
        { role: "user", content: "In standard chess after 1. e4 e5, give the most common natural developing move for White." }
      ],
      tools: [],
      signal: AbortSignal.timeout(120_000)
    });

    expect(response).toMatchObject({ type: "final" });
    if (response.type === "final") expect(response.message).toContain("Nf3");
  }, 125_000);
});

async function defaultRetriever(): Promise<RagRetriever> {
  const documents = await FileRagCorpus.load({ directories: ["rag/corpus", "docs", "prompts", "training/data/samples"] });
  return new KeywordRagRetriever(documents);
}

function executor(
  platform = new InMemoryChessPlatform(),
  session: ToolContext["session"] = { id: "harness_session" as SessionId, mode: "idle" }
): AgentToolExecutor {
  return new AgentToolExecutor({
    requestId: "harness_request",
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
