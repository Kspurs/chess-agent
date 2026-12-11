import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

function environment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "3100",
    PUBLIC_BASE_URL: "http://localhost:3100",
    MCP_RESOURCE_URL: "http://localhost:3100/mcp",
    MCP_AUTH_ISSUER: "https://identity.example.com",
    MCP_AUTH_AUDIENCE: "https://mcp.example.com",
    MCP_AUTH_JWKS_URL: "https://identity.example.com/.well-known/jwks.json",
    MCP_AUTHORIZATION_ENDPOINT: "https://identity.example.com/authorize",
    MCP_TOKEN_ENDPOINT: "https://identity.example.com/token",
    MCP_ALLOWED_HOSTS: "localhost,127.0.0.1",
    LICHESS_CLIENT_ID: "example.com",
    LICHESS_REDIRECT_URI: "http://localhost:3100/oauth/lichess/callback",
    DATABASE_URL: "postgresql://localhost/chess",
    TOKEN_ENCRYPTION_KEY: `base64:${Buffer.alloc(32, 3).toString("base64")}`
  };
}

describe("configuration", () => {
  it("parses a complete environment and applies safe defaults", () => {
    const config = loadConfig(environment());
    expect(config.port).toBe(3100);
    expect(config.allowedHosts).toEqual(["localhost", "127.0.0.1"]);
    expect(config.lichessOAuthScopes).toEqual([]);
    expect(config.tokenEncryptionKey).toHaveLength(32);
  });

  it("rejects malformed encryption keys and mismatched public origins", () => {
    expect(() => loadConfig({ ...environment(), TOKEN_ENCRYPTION_KEY: "bad" })).toThrow(/32-byte/u);
    expect(() => loadConfig({
      ...environment(),
      LICHESS_REDIRECT_URI: "http://attacker.example/callback"
    })).toThrow(/public server origin/u);
  });

  it("requires HTTPS for production auth and public URLs", () => {
    expect(() => loadConfig({ ...environment(), NODE_ENV: "production" })).toThrow(/HTTPS/u);
  });
});
