import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import type { ToolName } from "@chess-agent/agent-tools";
import type { AgentMessage, AgentModel, ModelResponse } from "./index.js";

export interface OpenAICompatibleChatModelOptions {
  readonly apiKey?: string;
  readonly baseURL: string;
  readonly model: string;
  readonly client?: Pick<OpenAI, "chat">;
}

/** Generic OpenAI-compatible Chat Completions adapter for third-party model providers. */
export class OpenAICompatibleChatModel implements AgentModel {
  readonly #client: Pick<OpenAI, "chat">;
  readonly #model: string;

  constructor(options: OpenAICompatibleChatModelOptions) {
    this.#client = options.client ?? new OpenAI({ apiKey: options.apiKey, baseURL: options.baseURL });
    this.#model = options.model;
  }

  async respond({ messages, tools, signal }: Parameters<AgentModel["respond"]>[0]): Promise<ModelResponse> {
    const response = await this.#client.chat.completions.create({
      model: this.#model,
      messages: toChatMessages(messages),
      ...(tools.length === 0 ? {} : {
        tools: tools.map<ChatCompletionTool>((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
          }
        })),
        tool_choice: "auto" as const,
        parallel_tool_calls: false,
      }),
      temperature: 0.2
    }, { signal });

    const choice = response.choices[0];
    if (choice === undefined) throw new Error("OpenAI-compatible provider returned no choices");
    const usage = {
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0
    };
    const calls = (choice.message.tool_calls ?? [])
      .filter((call) => call.type === "function")
      .map((call) => ({
        id: call.id,
        name: call.function.name as ToolName,
        arguments: parseArguments(call.function.arguments)
      }));
    if (calls.length > 0) return { type: "tool_calls", calls, usage };
    return { type: "final", message: choice.message.content ?? "", usage };
  }
}

export function toChatMessages(messages: readonly AgentMessage[]): ChatCompletionMessageParam[] {
  return messages.map((message): ChatCompletionMessageParam => {
    if (message.role === "tool") {
      return {
        role: "tool",
        tool_call_id: message.toolCallId,
        content: message.content
      };
    }
    if (message.role === "assistant" && message.toolCalls !== undefined) {
      return {
        role: "assistant",
        content: message.content,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments)
          }
        }))
      };
    }
    return { role: message.role, content: message.content };
  });
}

function parseArguments(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
