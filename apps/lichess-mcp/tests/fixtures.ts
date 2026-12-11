import type { AuthInfo } from "@modelcontextprotocol/server";
import type { AppConfig } from "../src/config.js";
import type { RequestContext } from "../src/context/request-context.js";
import { asUserId, type UserId } from "../src/domain/types.js";

export const userA = asUserId("usr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
export const userB = asUserId("usr_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

export function requestContext(userId: UserId): RequestContext {
  return {
    requestId: `req_${userId}`,
    principal: {
      userId,
      subject: userId,
      issuer: "https://identity.example.com",
      clientId: "test-client",
      scopes: new Set(["mcp:use"])
    },
    abortSignal: new AbortController().signal
  };
}

export function authInfo(userId: UserId, token = String(userId)): AuthInfo {
  return {
    token,
    clientId: "test-client",
    scopes: ["mcp:use"],
    expiresAt: Math.floor(Date.now() / 1_000) + 3_600,
    resource: new URL("http://localhost:3100/mcp"),
    extra: {
      userId,
      subject: userId,
      issuer: "https://identity.example.com"
    }
  };
}

export function testConfig(): AppConfig {
  return {
    environment: "test",
    host: "127.0.0.1",
    port: 3100,
    publicBaseUrl: new URL("http://localhost:3100"),
    mcpResourceUrl: new URL("http://localhost:3100/mcp"),
    mcpAuthIssuer: new URL("https://identity.example.com"),
    mcpAuthAudience: "https://mcp.example.com",
    mcpAuthJwksUrl: new URL("https://identity.example.com/.well-known/jwks.json"),
    mcpAuthorizationEndpoint: new URL("https://identity.example.com/oauth2/authorize"),
    mcpTokenEndpoint: new URL("https://identity.example.com/oauth2/token"),
    mcpRequiredScope: "mcp:use",
    allowedHosts: ["localhost", "127.0.0.1"],
    allowedOrigins: ["localhost", "127.0.0.1"],
    lichessBaseUrl: new URL("https://lichess.test"),
    lichessExplorerBaseUrl: new URL("https://explorer.lichess.test"),
    lichessClientId: "mcp.example.com",
    lichessRedirectUri: new URL("http://localhost:3100/oauth/lichess/callback"),
    lichessOAuthScopes: [],
    databaseUrl: "postgresql://unused",
    tokenEncryptionKey: new Uint8Array(32).fill(7),
    lichessRequestTimeoutMs: 5_000,
    lichessMaxResponseBytes: 100_000
  };
}
