import { describe, expect, it } from "vitest";
import type OpenAI from "openai";
import { TOOL_DESCRIPTORS } from "@chess-agent/agent-tools";
import { OpenAICompatibleChatModel, toChatMessages } from "./openai-compatible.js";

describe("OpenAICompatibleChatModel", () => {
  it("preserves assistant tool calls and tool outputs", () => {
    expect(toChatMessages([
      { role: "assistant", content: "", toolCalls: [{ id: "call_1", name: "list_recent_games", arguments: { limit: 1 } }] },
      { role: "tool", toolCallId: "call_1", name: "list_recent_games", content: "{\"ok\":true}" }
    ])).toEqual([
      {
        role: "assistant",
        content: "",
        tool_calls: [{
          id: "call_1",
          type: "function",
          function: { name: "list_recent_games", arguments: "{\"limit\":1}" }
        }]
      },
      { role: "tool", tool_call_id: "call_1", content: "{\"ok\":true}" }
    ]);
  });

  it("maps Chat Completions tool calls", async () => {
    let request: unknown;
    const client = {
      chat: {
        completions: {
          create: async (body: unknown) => {
            request = body;
            return {
              choices: [{
                message: {
                  tool_calls: [{
                    id: "call_1",
                    type: "function",
                    function: { name: "list_recent_games", arguments: "{\"limit\":1}" }
                  }]
                }
              }],
              usage: { prompt_tokens: 10, completion_tokens: 4 }
            };
          }
        }
      }
    } as unknown as Pick<OpenAI, "chat">;
    const model = new OpenAICompatibleChatModel({ client, model: "provider-model", baseURL: "https://example.com/v1" });

    const response = await model.respond({
      messages: [{ role: "user", content: "last game" }],
      tools: TOOL_DESCRIPTORS,
      signal: new AbortController().signal
    });

    expect(response).toMatchObject({
      type: "tool_calls",
      calls: [{ id: "call_1", name: "list_recent_games", arguments: { limit: 1 } }],
      usage: { inputTokens: 10, outputTokens: 4 }
    });
    expect(request).toMatchObject({ model: "provider-model", parallel_tool_calls: false });
  });

  it("maps final text", async () => {
    const client = {
      chat: {
        completions: {
          create: async () => ({
            choices: [{ message: { content: "Your review is ready." } }],
            usage: null
          })
        }
      }
    } as unknown as Pick<OpenAI, "chat">;

    const response = await new OpenAICompatibleChatModel({ client, model: "provider-model", baseURL: "https://example.com/v1" }).respond({
      messages: [{ role: "user", content: "review" }],
      tools: [],
      signal: new AbortController().signal
    });

    expect(response).toEqual({ type: "final", message: "Your review is ready.", usage: { inputTokens: 0, outputTokens: 0 } });
  });
});
