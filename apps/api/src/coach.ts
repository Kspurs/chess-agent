import { AgentRuntime, LangChainAgentRuntime, MemoryTraceSink, type AgentMessage, type AgentModel, type AgentRunResult } from "@chess-agent/agent-runtime";
import type { RagRetriever } from "@chess-agent/rag";
import type { AgentStateRepository } from "./file-store.js";
import type { AgentRunRequest, AgentRunner } from "./index.js";
import type { ServerConfig } from "./server.js";

export class ChessCoach implements AgentRunner {
  constructor(
    private readonly config: Pick<ServerConfig, "agentFramework" | "modelName" | "modelBaseUrl" | "ragTopK" | "agentTimeoutMs">,
    private readonly model: AgentModel,
    private readonly policy: string,
    private readonly retriever: RagRetriever | undefined,
    private readonly state: AgentStateRepository
  ) {}

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    // Generated reports use an isolated prompt and never become chat history.
    const report = request.reportEvidence;
    const stored = report ? undefined : await this.state.load(request.userId, request.sessionId);
    const history = compactConversationHistory(stored?.history ?? []);
    const instructions = {
      systemPolicy: this.policy + (report ? "\nVerified Stockfish review evidence:\n" + report : reviewEvidence(request.reviewContext)),
      ...(report || this.retriever === undefined ? {} : { retriever: this.retriever }),
      retrievalLimit: this.config.ragTopK,
      timeoutMs: this.config.agentTimeoutMs
    };
    const runtime = this.config.agentFramework === "langchain"
      ? new LangChainAgentRuntime(undefined, new MemoryTraceSink(), {
          ...instructions,
          model: this.config.modelName,
          baseUrl: this.config.modelBaseUrl,
          contextLength: 8_192
        })
      : new AgentRuntime(this.model, undefined, new MemoryTraceSink(), instructions);
    const result = await runtime.run(request.message, history);
    if (!report) await this.state.save(request.userId, {
      session: { id: request.sessionId, mode: "idle" },
      history: compactConversationHistory(result.messages)
    });
    return {
      ...result,
      actions: [],
      // The assembled prompt and engine evidence are internal.
      messages: result.messages.filter(({ role }) => role !== "system")
    };
  }
}

function reviewEvidence(context: AgentRunRequest["reviewContext"]): string {
  if (context === undefined) return "";
  const { artifact, ply, variation } = context;
  const position = artifact.positions?.find((entry) => entry.ply === ply);
  const moments = ply === undefined ? artifact.criticalMoments : artifact.criticalMoments.filter((moment) => moment.ply === ply + 1);
  return "\n\nVerified Stockfish review evidence (moves use UCI notation):\n" + JSON.stringify({
    gameId: artifact.gameId,
    depth: artifact.engineDepth,
    analyzedPositions: artifact.analyzedPositions,
    ...(variation ? { position: { fen: variation.fen, basePly: ply, variationStep: variation.step } }
      : position === undefined ? {} : { position }),
    criticalMoments: moments
  });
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
