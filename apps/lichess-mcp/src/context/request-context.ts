import { randomUUID } from "node:crypto";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { AuthenticatedPrincipal, UserId } from "../domain/types.js";

export interface RequestContext {
  readonly requestId: string;
  readonly principal: AuthenticatedPrincipal;
  readonly abortSignal: AbortSignal;
}

export function createRequestContext(authInfo: AuthInfo | undefined, abortSignal: AbortSignal): RequestContext {
  if (authInfo === undefined) throw new AuthenticationError("A verified MCP access token is required");
  const extra = authInfo.extra;
  if (
    extra === undefined ||
    typeof extra.userId !== "string" ||
    typeof extra.subject !== "string" ||
    typeof extra.issuer !== "string"
  ) {
    throw new AuthenticationError("The verified MCP principal is incomplete");
  }
  return {
    requestId: randomUUID(),
    principal: {
      userId: extra.userId as UserId,
      subject: extra.subject,
      issuer: extra.issuer,
      clientId: authInfo.clientId,
      scopes: new Set(authInfo.scopes)
    },
    abortSignal
  };
}

export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthenticationError";
  }
}
