import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { createJwtMcpTokenVerifier, deriveUserId } from "../src/auth/mcp-auth.js";

describe("MCP JWT authentication", () => {
  it("verifies issuer/audience and derives a stable opaque user ID", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = "test-key";
    const verifier = createJwtMcpTokenVerifier({
      issuer: new URL("https://issuer.example"),
      audience: "https://mcp.example",
      resource: new URL("https://mcp.example/mcp"),
      getKey: createLocalJWKSet({ keys: [publicJwk] })
    });
    const token = await new SignJWT({ scope: "mcp:use profile", client_id: "client-1" })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer("https://issuer.example")
      .setAudience("https://mcp.example")
      .setSubject("subject-1")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    const auth = await verifier.verifyAccessToken(token);
    expect(auth.scopes).toEqual(["mcp:use", "profile"]);
    expect(auth.clientId).toBe("client-1");
    expect(auth.extra?.userId).toBe(deriveUserId("https://issuer.example", "subject-1"));
    expect(deriveUserId("https://issuer.example", "subject-2")).not.toBe(auth.extra?.userId);
  });

  it("rejects a token for another audience", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = "test-key";
    const verifier = createJwtMcpTokenVerifier({
      issuer: new URL("https://issuer.example"),
      audience: "expected",
      resource: new URL("https://mcp.example/mcp"),
      getKey: createLocalJWKSet({ keys: [publicJwk] })
    });
    const token = await new SignJWT({ scope: "mcp:use" })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer("https://issuer.example")
      .setAudience("other")
      .setSubject("subject-1")
      .setExpirationTime("1h")
      .sign(privateKey);
    await expect(verifier.verifyAccessToken(token)).rejects.toThrow(/Invalid MCP access token/u);
  });
});
