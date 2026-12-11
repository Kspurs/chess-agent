import { z } from "zod";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3100),
  PUBLIC_BASE_URL: z.url(),
  MCP_RESOURCE_URL: z.url(),
  MCP_AUTH_ISSUER: z.url(),
  MCP_AUTH_AUDIENCE: z.string().min(1),
  MCP_AUTH_JWKS_URL: z.url(),
  MCP_AUTHORIZATION_ENDPOINT: z.url(),
  MCP_TOKEN_ENDPOINT: z.url(),
  MCP_REQUIRED_SCOPE: z.string().min(1).default("mcp:use"),
  MCP_ALLOWED_HOSTS: z.string().min(1),
  MCP_ALLOWED_ORIGINS: z.string().default(""),
  LICHESS_BASE_URL: z.url().default("https://lichess.org"),
  LICHESS_EXPLORER_BASE_URL: z.url().default("https://explorer.lichess.org"),
  LICHESS_CLIENT_ID: z.string().min(1),
  LICHESS_REDIRECT_URI: z.url(),
  LICHESS_OAUTH_SCOPES: z.string().default(""),
  DATABASE_URL: z.string().min(1),
  TOKEN_ENCRYPTION_KEY: z.string().min(1),
  LICHESS_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
  LICHESS_MAX_RESPONSE_BYTES: z.coerce.number().int().min(1_024).max(20_000_000).default(2_000_000)
});

export interface AppConfig {
  readonly environment: "development" | "test" | "production";
  readonly host: string;
  readonly port: number;
  readonly publicBaseUrl: URL;
  readonly mcpResourceUrl: URL;
  readonly mcpAuthIssuer: URL;
  readonly mcpAuthAudience: string;
  readonly mcpAuthJwksUrl: URL;
  readonly mcpAuthorizationEndpoint: URL;
  readonly mcpTokenEndpoint: URL;
  readonly mcpRequiredScope: string;
  readonly allowedHosts: readonly string[];
  readonly allowedOrigins: readonly string[];
  readonly lichessBaseUrl: URL;
  readonly lichessExplorerBaseUrl: URL;
  readonly lichessClientId: string;
  readonly lichessRedirectUri: URL;
  readonly lichessOAuthScopes: readonly string[];
  readonly databaseUrl: string;
  readonly tokenEncryptionKey: Uint8Array;
  readonly lichessRequestTimeoutMs: number;
  readonly lichessMaxResponseBytes: number;
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const value = environmentSchema.parse(environment);
  const config: AppConfig = {
    environment: value.NODE_ENV,
    host: value.HOST,
    port: value.PORT,
    publicBaseUrl: new URL(value.PUBLIC_BASE_URL),
    mcpResourceUrl: new URL(value.MCP_RESOURCE_URL),
    mcpAuthIssuer: new URL(value.MCP_AUTH_ISSUER),
    mcpAuthAudience: value.MCP_AUTH_AUDIENCE,
    mcpAuthJwksUrl: new URL(value.MCP_AUTH_JWKS_URL),
    mcpAuthorizationEndpoint: new URL(value.MCP_AUTHORIZATION_ENDPOINT),
    mcpTokenEndpoint: new URL(value.MCP_TOKEN_ENDPOINT),
    mcpRequiredScope: value.MCP_REQUIRED_SCOPE,
    allowedHosts: splitList(value.MCP_ALLOWED_HOSTS),
    allowedOrigins: splitList(value.MCP_ALLOWED_ORIGINS),
    lichessBaseUrl: new URL(value.LICHESS_BASE_URL),
    lichessExplorerBaseUrl: new URL(value.LICHESS_EXPLORER_BASE_URL),
    lichessClientId: value.LICHESS_CLIENT_ID,
    lichessRedirectUri: new URL(value.LICHESS_REDIRECT_URI),
    lichessOAuthScopes: splitList(value.LICHESS_OAUTH_SCOPES),
    databaseUrl: value.DATABASE_URL,
    tokenEncryptionKey: parseEncryptionKey(value.TOKEN_ENCRYPTION_KEY),
    lichessRequestTimeoutMs: value.LICHESS_REQUEST_TIMEOUT_MS,
    lichessMaxResponseBytes: value.LICHESS_MAX_RESPONSE_BYTES
  };
  validateUrlPolicy(config);
  return config;
}

function splitList(value: string): string[] {
  return value.split(/[\s,]+/u).map((item) => item.trim()).filter(Boolean);
}

function parseEncryptionKey(value: string): Uint8Array {
  const encoded = value.startsWith("base64:") ? value.slice("base64:".length) : value;
  const key = Buffer.from(encoded, "base64");
  if (key.byteLength !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  return key;
}

function validateUrlPolicy(config: AppConfig): void {
  if (config.mcpResourceUrl.href !== new URL("/mcp", config.publicBaseUrl).href) {
    throw new Error("MCP_RESOURCE_URL must equal PUBLIC_BASE_URL resolved with /mcp");
  }
  if (config.lichessRedirectUri.origin !== config.publicBaseUrl.origin) {
    throw new Error("LICHESS_REDIRECT_URI must use the public server origin");
  }
  if (config.environment === "production") {
    const urls = [
      config.publicBaseUrl,
      config.mcpResourceUrl,
      config.mcpAuthIssuer,
      config.mcpAuthJwksUrl,
      config.mcpAuthorizationEndpoint,
      config.mcpTokenEndpoint,
      config.lichessRedirectUri
    ];
    if (urls.some((url) => url.protocol !== "https:")) {
      throw new Error("Production authentication and public URLs must use HTTPS");
    }
  }
}
