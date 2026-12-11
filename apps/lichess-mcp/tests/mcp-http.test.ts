import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/server";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { LichessOAuthCoordinator } from "../src/auth/lichess-oauth.js";
import { LichessClient } from "../src/lichess/client.js";
import { SerialLichessRateLimiter } from "../src/lichess/rate-limiter.js";
import { createLichessMcpServer } from "../src/mcp/server.js";
import { createHttpTransport, type HttpTransport } from "../src/mcp/transport.js";
import { AuditService } from "../src/security/audit.js";
import { AesGcmTokenVault } from "../src/security/token-vault.js";
import { MemoryRepositories } from "../src/storage/memory.js";
import { authInfo, testConfig, userA, userB } from "./fixtures.js";

describe("MCP Streamable HTTP", () => {
  let http: HttpTransport | undefined;
  const clients: Client[] = [];

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    if (http !== undefined) await http.close();
    http = undefined;
  });

  it("requires OAuth and keeps tool results isolated by authenticated principal", async () => {
    const repositories = new MemoryRepositories();
    const vault = new AesGcmTokenVault(new Uint8Array(32).fill(7));
    const limiter = new SerialLichessRateLimiter();
    const lichess = new LichessClient({
      baseUrl: new URL("https://lichess.test"),
      explorerBaseUrl: new URL("https://explorer.lichess.test"),
      credentials: repositories.lichessCredentials,
      tokenVault: vault,
      rateLimiter: limiter,
      fetch: async () => Response.json({ username: "unused" })
    });
    const oauth = new LichessOAuthCoordinator({
      clientId: "mcp.example.com",
      redirectUri: new URL("http://localhost:3100/oauth/lichess/callback"),
      baseUrl: new URL("https://lichess.test"),
      stateStore: repositories.oauthStates,
      credentials: repositories.lichessCredentials,
      tokenVault: vault,
      rateLimiter: limiter,
      scopes: []
    });
    const tokenVerifier: OAuthTokenVerifier = {
      verifyAccessToken: async (token) => {
        if (token === "token-a") return authInfo(userA, token);
        if (token === "token-b") return authInfo(userB, token);
        throw new Error("invalid token");
      }
    };
    http = createHttpTransport({
      config: testConfig(),
      tokenVerifier,
      lichessOAuth: oauth,
      createServer: () => createLichessMcpServer({
        lichess,
        oauth,
        audit: new AuditService(repositories.audit)
      })
    });

    const unauthenticated = await http.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "ping" }
    });
    expect(unauthenticated.statusCode).toBe(401);
    expect(unauthenticated.headers["www-authenticate"]).toContain("resource_metadata");

    const clientA = await createClient(http.app, "token-a");
    const clientB = await createClient(http.app, "token-b");
    clients.push(clientA, clientB);
    const tools = await clientA.listTools();
    expect(tools.tools.map(({ name }) => name)).toContain("lichess_connection_status");
    expect(tools.tools.some(({ inputSchema }) => JSON.stringify(inputSchema).includes("userId"))).toBe(false);

    await repositories.lichessCredentials.upsert(userA, {
      lichessUserId: "alice",
      username: "Alice",
      encryptedAccessToken: await vault.encrypt("lichess-a", { userId: userA }),
      grantedScopes: [],
      connectedAt: new Date()
    });
    const [resultA, resultB] = await Promise.all([
      clientA.callTool({ name: "lichess_connection_status", arguments: {} }),
      clientB.callTool({ name: "lichess_connection_status", arguments: {} })
    ]);
    expect(resultA.structuredContent).toMatchObject({ connected: true, username: "Alice" });
    expect(resultB.structuredContent).toEqual({ connected: false });
    expect(repositories.auditValues.map(({ userId }) => userId).sort()).toEqual([userA, userB].sort());
  });

  it("publishes OAuth protected-resource metadata", async () => {
    const repositories = new MemoryRepositories();
    const vault = new AesGcmTokenVault(new Uint8Array(32).fill(7));
    const limiter = new SerialLichessRateLimiter();
    const oauth = new LichessOAuthCoordinator({
      clientId: "mcp.example.com",
      redirectUri: new URL("http://localhost:3100/oauth/lichess/callback"),
      baseUrl: new URL("https://lichess.test"),
      stateStore: repositories.oauthStates,
      credentials: repositories.lichessCredentials,
      tokenVault: vault,
      rateLimiter: limiter,
      scopes: []
    });
    const lichess = new LichessClient({
      baseUrl: new URL("https://lichess.test"),
      explorerBaseUrl: new URL("https://explorer.lichess.test"),
      credentials: repositories.lichessCredentials,
      tokenVault: vault,
      rateLimiter: limiter
    });
    http = createHttpTransport({
      config: testConfig(),
      tokenVerifier: { verifyAccessToken: async (token) => authInfo(userA, token) },
      lichessOAuth: oauth,
      createServer: () => createLichessMcpServer({ lichess, oauth, audit: new AuditService(repositories.audit) })
    });
    const response = await http.app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource/mcp" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      resource: "http://localhost:3100/mcp",
      authorization_servers: ["https://identity.example.com"]
    });
  });
});

async function createClient(app: FastifyInstance, token: string): Promise<Client> {
  const client = new Client({ name: `test-${token}`, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost:3100/mcp"), {
    authProvider: { token: async () => token },
    fetch: fastifyFetch(app)
  });
  await client.connect(transport);
  return client;
}

function fastifyFetch(app: FastifyInstance): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const payload = request.method === "GET" || request.method === "HEAD"
      ? undefined
      : Buffer.from(await request.arrayBuffer());
    const injected = await app.inject({
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      ...(payload === undefined ? {} : { payload })
    });
    const headers = new Headers();
    for (const [key, value] of Object.entries(injected.headers)) {
      if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : String(value));
    }
    return new Response(injected.rawPayload, {
      status: injected.statusCode,
      headers
    });
  };
}
