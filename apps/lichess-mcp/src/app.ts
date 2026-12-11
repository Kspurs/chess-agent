import type { AppConfig } from "./config.js";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { createJwtMcpTokenVerifier } from "./auth/mcp-auth.js";
import { LichessOAuthCoordinator } from "./auth/lichess-oauth.js";
import { LichessClient } from "./lichess/client.js";
import { SerialLichessRateLimiter } from "./lichess/rate-limiter.js";
import { createLichessMcpServer } from "./mcp/server.js";
import { createHttpTransport, type HttpTransport } from "./mcp/transport.js";
import { AuditService } from "./security/audit.js";
import { AesGcmTokenVault } from "./security/token-vault.js";
import { createPostgresRepositories } from "./storage/postgres.js";
import type { Repositories } from "./storage/ports.js";

export interface Application {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface ApplicationOverrides {
  readonly repositories?: Repositories;
  readonly tokenVerifier?: OAuthTokenVerifier;
  readonly fetch?: typeof fetch;
  readonly transportFactory?: (dependencies: Parameters<typeof createHttpTransport>[0]) => HttpTransport;
}

export function createApplication(config: AppConfig, overrides: ApplicationOverrides = {}): Application {
  const repositories = overrides.repositories ?? createPostgresRepositories(config.databaseUrl);
  const tokenVault = new AesGcmTokenVault(config.tokenEncryptionKey);
  const rateLimiter = new SerialLichessRateLimiter();
  const lichess = new LichessClient({
    baseUrl: config.lichessBaseUrl,
    explorerBaseUrl: config.lichessExplorerBaseUrl,
    credentials: repositories.lichessCredentials,
    tokenVault,
    rateLimiter,
    requestTimeoutMs: config.lichessRequestTimeoutMs,
    maxResponseBytes: config.lichessMaxResponseBytes,
    ...(overrides.fetch === undefined ? {} : { fetch: overrides.fetch })
  });
  const oauth = new LichessOAuthCoordinator({
    clientId: config.lichessClientId,
    redirectUri: config.lichessRedirectUri,
    baseUrl: config.lichessBaseUrl,
    stateStore: repositories.oauthStates,
    credentials: repositories.lichessCredentials,
    tokenVault,
    rateLimiter,
    scopes: config.lichessOAuthScopes,
    requestTimeoutMs: config.lichessRequestTimeoutMs,
    maxResponseBytes: config.lichessMaxResponseBytes,
    ...(overrides.fetch === undefined ? {} : { fetch: overrides.fetch })
  });
  const audit = new AuditService(repositories.audit);
  const tokenVerifier = overrides.tokenVerifier ?? createJwtMcpTokenVerifier({
    issuer: config.mcpAuthIssuer,
    audience: config.mcpAuthAudience,
    resource: config.mcpResourceUrl,
    jwksUrl: config.mcpAuthJwksUrl
  });
  const transportFactory = overrides.transportFactory ?? createHttpTransport;
  const transport = transportFactory({
    config,
    tokenVerifier,
    lichessOAuth: oauth,
    createServer: () => createLichessMcpServer({ lichess, oauth, audit })
  });
  let started = false;
  return {
    start: async () => {
      if (started) return;
      await transport.start();
      started = true;
    },
    stop: async () => {
      if (started) await transport.close();
      await repositories.close();
      started = false;
    }
  };
}
