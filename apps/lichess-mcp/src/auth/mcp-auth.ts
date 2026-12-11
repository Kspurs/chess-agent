import { createHash } from "node:crypto";
import type { AuthInfo, OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { asUserId } from "../domain/types.js";

export interface JwtMcpTokenVerifierOptions {
  readonly issuer: URL;
  readonly audience: string;
  readonly resource: URL;
  readonly jwksUrl?: URL;
  readonly getKey?: JWTVerifyGetKey;
  readonly now?: () => Date;
}

export function createJwtMcpTokenVerifier(options: JwtMcpTokenVerifierOptions): OAuthTokenVerifier {
  const key = options.getKey ?? (options.jwksUrl === undefined ? undefined : createRemoteJWKSet(options.jwksUrl));
  if (key === undefined) throw new Error("A JWKS URL or key resolver is required");
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      try {
        const now = options.now?.();
        const { payload } = await jwtVerify(token, key, {
          issuer: options.issuer.href.replace(/\/$/u, ""),
          audience: options.audience,
          ...(now === undefined ? {} : { currentDate: now })
        });
        if (typeof payload.sub !== "string" || payload.sub.length === 0) throw new Error("Access token has no subject");
        if (typeof payload.exp !== "number") throw new Error("Access token has no expiration");
        const clientId = claimString(payload.client_id) ?? claimString(payload.azp) ?? "unknown-client";
        const scopes = parseScopes(payload.scope, payload.scp);
        const issuer = claimString(payload.iss) ?? options.issuer.href.replace(/\/$/u, "");
        return {
          token,
          clientId,
          scopes,
          expiresAt: payload.exp,
          resource: options.resource,
          extra: {
            userId: deriveUserId(issuer, payload.sub),
            subject: payload.sub,
            issuer
          }
        };
      } catch (error) {
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          error instanceof Error ? `Invalid MCP access token: ${error.message}` : "Invalid MCP access token"
        );
      }
    }
  };
}

export function deriveUserId(issuer: string, subject: string): ReturnType<typeof asUserId> {
  const digest = createHash("sha256").update(issuer).update("\0").update(subject).digest("base64url");
  return asUserId(`usr_${digest.slice(0, 32)}`);
}

function claimString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseScopes(scope: unknown, scp: unknown): string[] {
  if (typeof scope === "string") return scope.split(/\s+/u).filter(Boolean);
  if (Array.isArray(scp) && scp.every((item) => typeof item === "string")) return [...scp];
  if (typeof scp === "string") return scp.split(/\s+/u).filter(Boolean);
  return [];
}
