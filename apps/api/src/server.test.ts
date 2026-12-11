import { describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import type { UserId } from "@chess-agent/shared-types";
import { LichessApiPuzzleProvider, readServerConfig } from "./server.js";

describe("server configuration", () => {
  it("validates required secrets and parses the runtime configuration", () => {
    const config = readServerConfig({
      APP_TOKEN: "app",
      APP_USER_ID: "user_1",
      LICHESS_CLIENT_ID: "client",
      LICHESS_REDIRECT_URI: "http://localhost:3000/v1/oauth/lichess/callback",
      CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      STOCKFISH_PATH: "/usr/bin/stockfish",
      PORT: "3001",
      AGENT_TIMEOUT_MS: "120000"
    });
    expect(config).toMatchObject({ port: 3001, agentFramework: "custom", modelProvider: "ollama", modelName: "qwen3:4b", agentTimeoutMs: 120_000 });
    expect(() => readServerConfig({
      MODEL_PROVIDER: "openai",
      APP_TOKEN: "app",
      APP_USER_ID: "user_1",
      LICHESS_CLIENT_ID: "client",
      LICHESS_REDIRECT_URI: "http://localhost/callback",
      CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      STOCKFISH_PATH: "/usr/bin/stockfish"
    })).toThrow("OPENAI_API_KEY");
    expect(() => readServerConfig({
      MODEL_PROVIDER: "openai-compatible",
      MODEL_BASE_URL: "https://api.deepseek.com",
      MODEL_NAME: "deepseek-chat",
      APP_TOKEN: "app",
      APP_USER_ID: "user_1",
      LICHESS_CLIENT_ID: "client",
      LICHESS_REDIRECT_URI: "http://localhost/callback",
      CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      STOCKFISH_PATH: "/usr/bin/stockfish"
    })).toThrow("MODEL_API_KEY");
    expect(() => readServerConfig({})).toThrow("CREDENTIAL_ENCRYPTION_KEY_BASE64");
  });

  it("can select OpenAI-compatible third-party providers", () => {
    const config = readServerConfig({
      MODEL_PROVIDER: "openai-compatible",
      MODEL_API_KEY: "provider-key",
      MODEL_BASE_URL: "https://api.deepseek.com",
      MODEL_NAME: "deepseek-chat",
      APP_TOKEN: "app",
      APP_USER_ID: "user_1",
      LICHESS_CLIENT_ID: "client",
      LICHESS_REDIRECT_URI: "http://localhost:3000/v1/oauth/lichess/callback",
      CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      STOCKFISH_PATH: "/usr/bin/stockfish"
    });

    expect(config).toMatchObject({
      modelProvider: "openai-compatible",
      modelApiKey: "provider-key",
      modelBaseUrl: "https://api.deepseek.com",
      modelName: "deepseek-chat"
    });
  });

  it("can select LangChain as the agent framework for local Ollama models", () => {
    const config = readServerConfig({
      AGENT_FRAMEWORK: "langchain",
      MODEL_PROVIDER: "ollama",
      APP_TOKEN: "app",
      APP_USER_ID: "user_1",
      LICHESS_CLIENT_ID: "client",
      LICHESS_REDIRECT_URI: "http://localhost:3000/v1/oauth/lichess/callback",
      CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      STOCKFISH_PATH: "/usr/bin/stockfish"
    });

    expect(config.agentFramework).toBe("langchain");
    expect(() => readServerConfig({
      AGENT_FRAMEWORK: "langchain",
      MODEL_PROVIDER: "openai",
      OPENAI_API_KEY: "sk-test",
      APP_TOKEN: "app",
      APP_USER_ID: "user_1",
      LICHESS_CLIENT_ID: "client",
      LICHESS_REDIRECT_URI: "http://localhost/callback",
      CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      STOCKFISH_PATH: "/usr/bin/stockfish"
    })).toThrow("AGENT_FRAMEWORK=langchain");
  });

  it("loads the default RAG corpus from the repository root", () => {
    const config = readServerConfig({
      APP_TOKEN: "app",
      APP_USER_ID: "user_1",
      LICHESS_CLIENT_ID: "client",
      LICHESS_REDIRECT_URI: "http://localhost:3000/v1/oauth/lichess/callback",
      CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 1).toString("base64"),
      STOCKFISH_PATH: "/usr/bin/stockfish"
    });

    expect(config.ragCorpusDirectories).toContain(resolve("rag/corpus"));
  });

  it("retries the puzzle endpoint anonymously when the token lacks puzzle scope", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        game: { pgn: "1. e4 e5 2. Nf3 Nc6" },
        puzzle: {
          id: "abc12",
          initialPly: 1,
          rating: 1500,
          solution: ["g1f3", "b8c6"],
          themes: ["opening"]
        }
      }), { status: 200, headers: { "content-type": "application/json" } }));
    const provider = new LichessApiPuzzleProvider(
      { get: async () => ({ accessToken: "token-without-puzzle-scope" }) },
      "https://lichess.test",
      fetcher
    );

    await expect(provider.fetchPuzzle({ requestedBy: "user_1" as UserId, rating: 1500 })).resolves.toMatchObject({
      id: "abc12",
      rating: 1500,
      solution: ["g1f3", "b8c6"]
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("authorization")).toBe(true);
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).has("authorization")).toBe(false);
  });
});
