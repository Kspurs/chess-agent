import { describe, expect, it } from "vitest";
import { LichessOAuthCoordinator } from "../src/auth/lichess-oauth.js";
import { SerialLichessRateLimiter } from "../src/lichess/rate-limiter.js";
import { AesGcmTokenVault } from "../src/security/token-vault.js";
import { MemoryRepositories } from "../src/storage/memory.js";
import { requestContext, userA } from "./fixtures.js";

describe("Lichess OAuth PKCE", () => {
  it("links the callback to one internal user and consumes state once", async () => {
    const repositories = new MemoryRepositories();
    const vault = new AesGcmTokenVault(new Uint8Array(32).fill(4));
    const requests: Array<{ url: string; authorization: string | null; body: string }> = [];
    const oauth = new LichessOAuthCoordinator({
      clientId: "example.com",
      redirectUri: new URL("https://mcp.example/oauth/lichess/callback"),
      baseUrl: new URL("https://lichess.test"),
      stateStore: repositories.oauthStates,
      credentials: repositories.lichessCredentials,
      tokenVault: vault,
      rateLimiter: new SerialLichessRateLimiter(),
      scopes: [],
      now: () => new Date("2026-09-25T00:00:00Z"),
      fetch: async (input, init) => {
        requests.push({
          url: String(input),
          authorization: new Headers(init?.headers).get("authorization"),
          body: String(init?.body ?? "")
        });
        return String(input).endsWith("/api/token")
          ? Response.json({ access_token: "lip_secret_token", token_type: "bearer" })
          : Response.json({ id: "alice", username: "Alice" });
      }
    });
    const authorizationUrl = await oauth.start(requestContext(userA), "/settings");
    expect(authorizationUrl.pathname).toBe("/oauth");
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    const state = authorizationUrl.searchParams.get("state");
    expect(state).toBeTruthy();
    const completion = await oauth.complete("authorization_code_1", state!);
    expect(completion).toMatchObject({ userId: userA, username: "Alice", redirectAfterConnect: "/settings" });
    const stored = await repositories.lichessCredentials.findByUserId(userA);
    expect(stored?.encryptedAccessToken).not.toContain("lip_secret_token");
    await expect(vault.decrypt(stored!.encryptedAccessToken, { userId: userA })).resolves.toBe("lip_secret_token");
    expect(requests[0]?.body).toContain("code_verifier=");
    expect(requests[1]?.authorization).toBe("Bearer lip_secret_token");
    await expect(oauth.complete("authorization_code_1", state!)).rejects.toThrow(/already used/u);
  });

  it("rejects open redirects before creating OAuth state", async () => {
    const repositories = new MemoryRepositories();
    const oauth = new LichessOAuthCoordinator({
      clientId: "example.com",
      redirectUri: new URL("https://mcp.example/callback"),
      baseUrl: new URL("https://lichess.test"),
      stateStore: repositories.oauthStates,
      credentials: repositories.lichessCredentials,
      tokenVault: new AesGcmTokenVault(new Uint8Array(32).fill(4)),
      rateLimiter: new SerialLichessRateLimiter(),
      scopes: []
    });
    await expect(oauth.start(requestContext(userA), "//attacker.example")).rejects.toThrow(/local absolute path/u);
    expect(repositories.oauthStateValues.size).toBe(0);
  });

  it("pauses for a minute and retries when the token endpoint returns 429", async () => {
    const repositories = new MemoryRepositories();
    let now = 1_000;
    let tokenCalls = 0;
    const sleeps: number[] = [];
    const limiter = new SerialLichessRateLimiter({
      now: () => now,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        now += milliseconds;
      }
    });
    const oauth = new LichessOAuthCoordinator({
      clientId: "example.com",
      redirectUri: new URL("https://mcp.example/callback"),
      baseUrl: new URL("https://lichess.test"),
      stateStore: repositories.oauthStates,
      credentials: repositories.lichessCredentials,
      tokenVault: new AesGcmTokenVault(new Uint8Array(32).fill(4)),
      rateLimiter: limiter,
      scopes: [],
      now: () => new Date(now),
      fetch: async (input) => {
        if (String(input).endsWith("/api/token")) {
          tokenCalls += 1;
          if (tokenCalls === 1) return new Response("rate limited", { status: 429 });
          return Response.json({ access_token: "lip_secret_token" });
        }
        return Response.json({ id: "alice", username: "Alice" });
      }
    });
    const authorizationUrl = await oauth.start(requestContext(userA));
    await oauth.complete("authorization_code_1", authorizationUrl.searchParams.get("state")!);
    expect(tokenCalls).toBe(2);
    expect(sleeps).toEqual([60_000]);
  });

  it("rejects oversized OAuth responses before parsing or storing a token", async () => {
    const repositories = new MemoryRepositories();
    const oauth = new LichessOAuthCoordinator({
      clientId: "example.com",
      redirectUri: new URL("https://mcp.example/callback"),
      baseUrl: new URL("https://lichess.test"),
      stateStore: repositories.oauthStates,
      credentials: repositories.lichessCredentials,
      tokenVault: new AesGcmTokenVault(new Uint8Array(32).fill(4)),
      rateLimiter: new SerialLichessRateLimiter(),
      scopes: [],
      maxResponseBytes: 20,
      fetch: async () => Response.json({ access_token: "lip_secret_token" })
    });
    const authorizationUrl = await oauth.start(requestContext(userA));
    await expect(oauth.complete(
      "authorization_code_1",
      authorizationUrl.searchParams.get("state")!
    )).rejects.toThrow(/size limit/u);
    await expect(repositories.lichessCredentials.findByUserId(userA)).resolves.toBeUndefined();
  });
});
