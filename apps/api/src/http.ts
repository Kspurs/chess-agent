import type { FastifyRequest } from "fastify";
import { PlatformError } from "@chess-agent/platform-adapter";
import { PuzzleServiceError } from "@chess-agent/puzzle";
import { ReviewServiceError } from "@chess-agent/review";
import type { UserId } from "@chess-agent/shared-types";

export interface Authenticator {
  readonly cookieName?: string;
  verifyCookie?(token: string): UserId | undefined;
  authenticate(authorization: string | undefined): Promise<UserId | undefined>;
}

export class ApiHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function workflowError(error: unknown): ApiHttpError | undefined {
  if (error instanceof ApiHttpError) return error;
  if (error instanceof PlatformError) {
    const status = error.code === "NOT_FOUND" ? 404
      : error.code === "FORBIDDEN" ? 403
      : error.code === "CONFLICT" ? 409
      : error.retryable ? 503 : 400;
    return new ApiHttpError(status, error.code, error.message);
  }
  if (error instanceof PuzzleServiceError || error instanceof ReviewServiceError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "FORBIDDEN" ? 403
      : error.code === "CONFLICT" || error.code === "COMPLETED" || error.code === "NOT_COMPLETED" ? 409 : 400;
    return new ApiHttpError(status, error.code, error.message);
  }
  return undefined;
}

export async function requireUser(request: FastifyRequest, authenticator: Authenticator): Promise<UserId> {
  const value = request.headers.authorization;
  const header = Array.isArray(value) ? value[0] : value;
  const cookieToken = browserSessionToken(request, authenticator.cookieName);
  const user = header === undefined && cookieToken !== undefined && authenticator.verifyCookie
    ? authenticator.verifyCookie(cookieToken)
    : await authenticator.authenticate(header ?? (cookieToken === undefined ? undefined : `Bearer ${cookieToken}`));
  if (user === undefined) throw new ApiHttpError(401, "UNAUTHENTICATED", "Authentication required");
  return user;
}

export async function optionalUser(request: FastifyRequest, auth: Authenticator) {
  return request.headers.authorization || browserSessionToken(request, auth.cookieName) ? requireUser(request, auth) : undefined;
}

export function browserSessionToken(request: FastifyRequest, name = "chess_agent_session"): string | undefined {
  return parseCookie(request.headers.cookie, name);
}

function parseCookie(header: string | undefined, name: string): string | undefined {
  const value = header?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
  if (value === undefined) return undefined;
  try { return decodeURIComponent(value); } catch { return undefined; }
}

export function requireInteger(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ApiHttpError(400, "BAD_REQUEST", `${name} is invalid`);
  }
  return value;
}

export function requireRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ApiHttpError(400, "BAD_REQUEST", "Request body must be an object");
  return value as Record<string, unknown>;
}

export function requireString(value: unknown, name: string, min: number, max: number): string {
  if (typeof value !== "string" || value.trim().length < min || value.length > max) throw new ApiHttpError(400, "BAD_REQUEST", `${name} is invalid`);
  return value;
}
