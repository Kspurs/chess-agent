import { describe, expect, it } from "vitest";
import { LichessClient } from "../src/lichess/client.js";
import { SerialLichessRateLimiter } from "../src/lichess/rate-limiter.js";
import { AesGcmTokenVault } from "../src/security/token-vault.js";
import { MemoryRepositories } from "../src/storage/memory.js";
import { requestContext, userA, userB } from "./fixtures.js";

describe("Lichess client tenant isolation", () => {
  it("selects credentials only from the authenticated request context", async () => {
    const repositories = new MemoryRepositories();
    const vault = new AesGcmTokenVault(new Uint8Array(32).fill(5));
    for (const [userId, username, token] of [[userA, "Alice", "token_a"], [userB, "Bob", "token_b"]] as const) {
      await repositories.lichessCredentials.upsert(userId, {
        lichessUserId: username.toLowerCase(),
        username,
        encryptedAccessToken: await vault.encrypt(token, { userId }),
        grantedScopes: [],
        connectedAt: new Date()
      });
    }
    const seen: string[] = [];
    const client = new LichessClient({
      baseUrl: new URL("https://lichess.test"),
      explorerBaseUrl: new URL("https://explorer.lichess.test"),
      credentials: repositories.lichessCredentials,
      tokenVault: vault,
      rateLimiter: new SerialLichessRateLimiter(),
      fetch: async (_input, init) => {
        const authorization = new Headers(init?.headers).get("authorization") ?? "";
        seen.push(authorization);
        return Response.json({ username: authorization.endsWith("token_a") ? "Alice" : "Bob" });
      }
    });
    await Promise.all([client.getMyAccount(requestContext(userA)), client.getMyAccount(requestContext(userB))]);
    expect(seen).toEqual(["Bearer token_a", "Bearer token_b"]);
  });

  it("retries a 429 only after a full minute pause", async () => {
    const repositories = new MemoryRepositories();
    const vault = new AesGcmTokenVault(new Uint8Array(32).fill(5));
    await repositories.lichessCredentials.upsert(userA, {
      lichessUserId: "alice",
      username: "Alice",
      encryptedAccessToken: await vault.encrypt("token_a", { userId: userA }),
      grantedScopes: [],
      connectedAt: new Date()
    });
    let now = 10_000;
    let calls = 0;
    const sleeps: number[] = [];
    const limiter = new SerialLichessRateLimiter({
      now: () => now,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        now += milliseconds;
      }
    });
    const client = new LichessClient({
      baseUrl: new URL("https://lichess.test"),
      explorerBaseUrl: new URL("https://explorer.lichess.test"),
      credentials: repositories.lichessCredentials,
      tokenVault: vault,
      rateLimiter: limiter,
      now: () => new Date(now),
      fetch: async () => {
        calls += 1;
        return calls === 1
          ? new Response("rate limited", { status: 429, headers: { "retry-after": "2" } })
          : Response.json({ username: "Alice" });
      }
    });
    await expect(client.getMyAccount(requestContext(userA))).resolves.toMatchObject({ username: "Alice" });
    expect(calls).toBe(2);
    expect(sleeps).toEqual([60_000]);
  });
});
