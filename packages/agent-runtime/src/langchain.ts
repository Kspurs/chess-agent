import { createAgent, tool } from "langchain";
import { ChatOllama } from "@langchain/ollama";
import { AIMessage, type BaseMessage, ToolMessage } from "@langchain/core/messages";
import {
  TOOL_DESCRIPTORS,
  type AgentToolExecutor,
  type ToolCall,
  type ToolDescriptor,
  type ToolResult
} from "@chess-agent/agent-tools";
import { renderRetrievedRagContext, type RagRetriever, type RetrievedRagDocument } from "@chess-agent/rag";
import {
  type AgentMessage,
  type AgentRunResult,
  type AgentRuntimeOptions,
  type AgentUiAction,
  AgentRuntimeError,
  type ModelUsage,
  type TraceSink
} from "./index.js";
import { cleanOllamaContent } from "./ollama.js";

export interface LangChainAgentRuntimeOptions extends AgentRuntimeOptions {
  readonly model?: string;
  readonly baseUrl?: string;
  readonly contextLength?: number;
}

export class LangChainAgentRuntime {
  readonly #timeoutMs: number;
  readonly #modelName: string;
  readonly #baseUrl: string;
  readonly #contextLength: number;

  constructor(
    private readonly tools: AgentToolExecutor | undefined,
    private readonly trace: TraceSink,
    private readonly options: LangChainAgentRuntimeOptions
  ) {
    this.#timeoutMs = positiveInteger(options.timeoutMs ?? 30_000, "timeoutMs");
    this.#modelName = options.model ?? "qwen3:4b";
    this.#baseUrl = options.baseUrl ?? "http://127.0.0.1:11434";
    this.#contextLength = options.contextLength ?? 8_192;
  }

  async run(userMessage: string, history: readonly AgentMessage[] = []): Promise<AgentRunResult> {
    if (userMessage.trim().length === 0) throw new AgentRuntimeError("INVALID_REQUEST", "User message cannot be empty");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("agent run timed out")), this.#timeoutMs);
    const inferredActions: AgentUiAction[] = [];
    const toolCalls: ToolCall[] = [];

    try {
      const retrieved = await retrieveContext(this.options.retriever, userMessage, this.options.retrievalLimit ?? 4, controller.signal);
      const prompt = assembleInstructions(this.options.systemPolicy, this.options.skills ?? [], retrieved);
      const langChainTools = this.tools === undefined ? [] : createLangChainTools(this.tools, {
        onToolStart: async (call) => {
          toolCalls.push(call);
          await this.trace.write({ type: "tool.started", step: toolCalls.length, toolCallId: call.id, toolName: call.name });
        },
        onToolComplete: async (call, result) => {
          if (result.ok) {
            const inferred = inferAction(call.name, result.value);
            if (inferred !== undefined) inferredActions.push(inferred);
          }
          await this.trace.write({
            type: "tool.completed",
            step: toolCalls.length,
            toolCallId: call.id,
            toolName: call.name,
            success: result.ok,
            ...(result.ok ? {} : { errorCode: result.error.code })
          });
        }
      });
      const agent = createAgent({
        model: new ChatOllama({
          model: this.#modelName,
          baseUrl: this.#baseUrl,
          temperature: 0.2,
          numCtx: this.#contextLength,
          keepAlive: "10m",
          think: false
        }),
        tools: langChainTools,
        systemPrompt: prompt
      });

      await this.trace.write({ type: "model.started", step: 1 });
      const state = await agent.invoke(
        {
          messages: [
            ...toLangChainInputMessages(history),
            { role: "user" as const, content: userMessage }
          ]
        },
        { signal: controller.signal, recursionLimit: Number.MAX_SAFE_INTEGER }
      );
      await this.trace.write({ type: "model.completed", step: Math.max(1, toolCalls.length + 1) });

      const messages = fromLangChainMessages(state.messages);
      const usage = collectUsage(state.messages);
      const message = finalAssistantText(state.messages);
      if (message.length === 0) throw new AgentRuntimeError("INVALID_MODEL_OUTPUT", "LangChain agent returned no final message");
      await this.trace.write({ type: "run.completed", step: Math.max(1, toolCalls.length + 1) });
      return {
        message,
        actions: uniqueActions(inferredActions),
        steps: Math.max(1, countAssistantTurns(state.messages)),
        usage,
        messages
      };
    } catch (error) {
      const normalized = controller.signal.aborted
        ? new AgentRuntimeError("TIMEOUT", "Agent run timed out")
        : error instanceof AgentRuntimeError
          ? error
          : new AgentRuntimeError("MODEL_FAILURE", "LangChain agent failed", { cause: error });
      await this.trace.write({ type: "run.failed", step: Math.max(1, toolCalls.length), errorCode: normalized.code });
      throw normalized;
    } finally {
      clearTimeout(timeout);
    }
  }
}

interface LangChainToolHooks {
  readonly onToolStart?: (call: ToolCall) => Promise<void>;
  readonly onToolComplete?: (call: ToolCall, result: ToolResult) => Promise<void>;
}

export function createLangChainTools(executor: AgentToolExecutor, hooks: LangChainToolHooks = {}) {
  return TOOL_DESCRIPTORS.map((descriptor) =>
    tool(
      async (args: unknown, config) => {
        const id = typeof config?.toolCall?.id === "string" ? config.toolCall.id : `langchain_${crypto.randomUUID()}`;
        const call: ToolCall = { id, name: descriptor.name, arguments: args ?? {} };
        await hooks.onToolStart?.(call);
        const result = await executor.execute(call);
        await hooks.onToolComplete?.(call, result);
        return JSON.stringify(result);
      },
      {
        name: descriptor.name,
        description: descriptor.description,
        schema: descriptor.inputSchema as ToolDescriptor["inputSchema"] & Record<string, unknown>
      }
    )
  );
}

async function retrieveContext(retriever: RagRetriever | undefined, userMessage: string, limit: number, signal: AbortSignal): Promise<readonly RetrievedRagDocument[]> {
  if (retriever === undefined) return [];
  return retriever.retrieve(userMessage, { limit, signal });
}

function assembleInstructions(policy: string, skills: readonly string[], retrieved: readonly RetrievedRagDocument[]): string {
  return [policy.trim(), ...skills.map((skill, index) => `Skill ${index + 1}:\n${skill.trim()}`), renderRetrievedRagContext(retrieved)]
    .filter(Boolean)
    .join("\n\n");
}

type LangChainInputMessage = { readonly role: "user" | "assistant"; readonly content: string };

function toLangChainInputMessages(history: readonly AgentMessage[]): LangChainInputMessage[] {
  return history.flatMap<LangChainInputMessage>((message) => {
    if (message.role === "user") return [{ role: "user" as const, content: message.content }];
    if (message.role === "assistant" && message.content.trim().length > 0) return [{ role: "assistant" as const, content: message.content }];
    return [];
  });
}

function fromLangChainMessages(messages: readonly BaseMessage[]): AgentMessage[] {
  return messages.flatMap<AgentMessage>((message) => {
    if (AIMessage.isInstance(message)) {
      return [{
        role: "assistant" as const,
        content: contentToString(message.content),
        ...(message.tool_calls === undefined || message.tool_calls.length === 0
          ? {}
          : {
              toolCalls: message.tool_calls.map((call) => ({
                id: call.id ?? `langchain_${crypto.randomUUID()}`,
                name: call.name as ToolCall["name"],
                arguments: call.args
              }))
            })
      }];
    }
    if (ToolMessage.isInstance(message)) {
      return [{
        role: "tool" as const,
        toolCallId: message.tool_call_id,
        name: message.name ?? "unknown",
        content: contentToString(message.content)
      }];
    }
    const type = message.getType();
    if (type === "human") return [{ role: "user" as const, content: contentToString(message.content) }];
    if (type === "system") return [{ role: "system" as const, content: contentToString(message.content) }];
    return [];
  });
}

function finalAssistantText(messages: readonly BaseMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message !== undefined && AIMessage.isInstance(message)) {
      const content = cleanOllamaContent(contentToString(message.content));
      if (content.length > 0) return content;
    }
  }
  return "";
}

function collectUsage(messages: readonly BaseMessage[]): ModelUsage {
  return messages.reduce<ModelUsage>((total, message) => {
    if (!AIMessage.isInstance(message) || message.usage_metadata === undefined) return total;
    const usage = message.usage_metadata as { readonly input_tokens?: number; readonly output_tokens?: number };
    return {
      inputTokens: total.inputTokens + (usage.input_tokens ?? 0),
      outputTokens: total.outputTokens + (usage.output_tokens ?? 0)
    };
  }, { inputTokens: 0, outputTokens: 0 });
}

function countAssistantTurns(messages: readonly BaseMessage[]): number {
  return messages.filter((message) => AIMessage.isInstance(message)).length;
}

function contentToString(content: BaseMessage["content"]): string {
  return typeof content === "string" ? content : JSON.stringify(content);
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`);
  return value;
}

function inferAction(toolName: ToolCall["name"], value: unknown): AgentUiAction | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if ((toolName === "create_game" || toolName === "get_game" || toolName === "make_move") &&
      typeof record.game === "object" && record.game !== null &&
      typeof (record.game as Record<string, unknown>).id === "string") {
    return { type: "open_game", resourceId: (record.game as Record<string, unknown>).id as string };
  }
  if (toolName === "create_puzzle" && typeof record.puzzleId === "string") return { type: "open_puzzle", resourceId: record.puzzleId };
  if (toolName === "get_review" && record.status === "succeeded" && typeof record.result === "object" && record.result !== null &&
      typeof (record.result as Record<string, unknown>).id === "string") {
    return { type: "open_review", resourceId: (record.result as Record<string, unknown>).id as string };
  }
  return undefined;
}

function uniqueActions(actions: readonly AgentUiAction[]): AgentUiAction[] {
  const seen = new Set<string>();
  return actions.filter((action) => {
    const key = JSON.stringify(action);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
