import {
  buildOAuthProtectedResourceMetadata,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  requireBearerAuth,
  type OAuthMetadata,
  type OAuthTokenVerifier
} from "@modelcontextprotocol/server";
import { createMcpFastifyApp } from "@modelcontextprotocol/fastify";
import { toWebRequest, type NodeIncomingMessageLike } from "@modelcontextprotocol/node";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { AppConfig } from "../config.js";
import type { LichessOAuthCoordinator } from "../auth/lichess-oauth.js";
import type { McpServer } from "@modelcontextprotocol/server";

export interface HttpTransportDependencies {
  readonly config: AppConfig;
  readonly tokenVerifier: OAuthTokenVerifier;
  readonly lichessOAuth: LichessOAuthCoordinator;
  readonly createServer: () => McpServer;
}

export interface HttpTransport {
  readonly app: FastifyInstance;
  start(): Promise<void>;
  close(): Promise<void>;
}

export function createHttpTransport(dependencies: HttpTransportDependencies): HttpTransport {
  const { config } = dependencies;
  const app = createMcpFastifyApp({
    host: config.host,
    allowedHosts: [...config.allowedHosts],
    ...(config.allowedOrigins.length === 0 ? {} : { allowedOrigins: [...config.allowedOrigins] })
  });
  const handler = createMcpHandler(() => dependencies.createServer(), {
    legacy: "stateless",
    maxRequestBodySize: 1_000_000,
    onerror: (error) => app.log.error({ err: error }, "MCP request failed")
  });
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(config.mcpResourceUrl);
  const requireAuth = requireBearerAuth({
    verifier: dependencies.tokenVerifier,
    requiredScopes: [config.mcpRequiredScope],
    resourceMetadataUrl
  });
  const oauthMetadata: OAuthMetadata = {
    issuer: trimTrailingSlash(config.mcpAuthIssuer.href),
    authorization_endpoint: config.mcpAuthorizationEndpoint.href,
    token_endpoint: config.mcpTokenEndpoint.href,
    jwks_uri: config.mcpAuthJwksUrl.href,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [config.mcpRequiredScope]
  };
  const protectedResourceMetadata = buildOAuthProtectedResourceMetadata({
    oauthMetadata,
    resourceServerUrl: config.mcpResourceUrl,
    resourceName: "Lichess MCP",
    scopesSupported: [config.mcpRequiredScope],
    serviceDocumentationUrl: new URL("/docs", config.publicBaseUrl),
    dangerouslyAllowInsecureIssuerUrl: config.environment !== "production"
  });

  app.get(new URL(resourceMetadataUrl).pathname, async (_request, reply) => {
    return reply.header("access-control-allow-origin", "*").send(protectedResourceMetadata);
  });
  app.get("/.well-known/oauth-protected-resource", async (_request, reply) => {
    return reply.header("access-control-allow-origin", "*").send(protectedResourceMetadata);
  });
  app.get("/.well-known/oauth-authorization-server", async (_request, reply) => {
    return reply.header("access-control-allow-origin", "*").send(oauthMetadata);
  });
  app.get("/healthz", async () => ({ status: "ok" }));
  app.get("/readyz", async () => ({ status: "ready" }));

  app.route({
    method: ["GET", "POST", "DELETE"],
    url: "/mcp",
    handler: async (request, reply) => {
      const parsedBody = request.body;
      const webRequest = await toWebRequest(request.raw as unknown as NodeIncomingMessageLike, parsedBody);
      const auth = await requireAuth(webRequest);
      if (auth instanceof Response) return sendWebResponse(reply, auth);
      const response = await handler.fetch(webRequest, {
        authInfo: auth,
        ...(parsedBody === undefined ? {} : { parsedBody })
      });
      return sendWebResponse(reply, response);
    }
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    "/oauth/lichess/callback",
    async (request, reply) => {
      if (request.query.error !== undefined) {
        return reply.code(400).send({ error: "lichess_authorization_denied" });
      }
      if (request.query.code === undefined || request.query.state === undefined) {
        return reply.code(400).send({ error: "missing_oauth_parameters" });
      }
      try {
        const completion = await dependencies.lichessOAuth.complete(request.query.code, request.query.state);
        const redirect = new URL(completion.redirectAfterConnect, config.publicBaseUrl);
        redirect.searchParams.set("lichess", "connected");
        redirect.searchParams.set("username", completion.username);
        return reply.redirect(redirect.href, 302);
      } catch (error) {
        app.log.warn({ err: error }, "Lichess OAuth callback failed");
        return reply.code(400).send({ error: "lichess_oauth_failed" });
      }
    }
  );

  app.get("/docs", async (_request, reply) => reply.type("text/plain; charset=utf-8").send(
    "Lichess MCP: connect with an MCP OAuth-capable client, then call lichess_start_oauth.\n"
  ));

  return {
    app,
    start: async () => {
      await app.listen({ host: config.host, port: config.port });
    },
    close: async () => {
      await handler.close();
      await app.close();
    }
  };
}

async function sendWebResponse(reply: FastifyReply, response: Response): Promise<FastifyReply> {
  reply.code(response.status);
  response.headers.forEach((value, key) => reply.header(key, value));
  if (response.status === 204 || response.body === null) return reply.send();
  return reply.send(Buffer.from(await response.arrayBuffer()));
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/$/u, "");
}
