import { describe, expect, it } from "vitest";
import { deriveUserId } from "../src/auth/mcp-auth.js";
import { MemoryRepositories } from "../src/storage/memory.js";
import { userA, userB } from "./fixtures.js";

describe("multi-user Lichess MCP architecture", () => {
  it("derives opaque tenant identity from issuer and subject", () => {
    const first = deriveUserId("https://issuer.example", "subject-a");
    expect(first).toMatch(/^usr_[A-Za-z0-9_-]{32}$/u);
    expect(first).toBe(deriveUserId("https://issuer.example", "subject-a"));
    expect(first).not.toBe(deriveUserId("https://issuer.example", "subject-b"));
    expect(first).not.toBe(deriveUserId("https://other.example", "subject-a"));
  });

  it("prevents one active Lichess account from being linked to two tenants", async () => {
    const repositories = new MemoryRepositories();
    const credential = {
      lichessUserId: "alice",
      username: "Alice",
      encryptedAccessToken: "encrypted",
      grantedScopes: [],
      connectedAt: new Date()
    };
    await repositories.lichessCredentials.upsert(userA, credential);
    await expect(repositories.lichessCredentials.upsert(userB, credential)).rejects.toThrow(/another user/u);
  });

  it("atomically consumes an OAuth state only once", async () => {
    const repositories = new MemoryRepositories();
    const now = new Date("2026-09-25T00:00:00Z");
    await repositories.oauthStates.put({
      stateHash: "hash",
      userId: userA,
      encryptedCodeVerifier: "encrypted",
      requestedScopes: [],
      redirectAfterConnect: "/",
      expiresAt: new Date(now.getTime() + 60_000)
    });
    await expect(repositories.oauthStates.consume("hash", now)).resolves.toMatchObject({ userId: userA });
    await expect(repositories.oauthStates.consume("hash", now)).resolves.toBeUndefined();
  });
});
