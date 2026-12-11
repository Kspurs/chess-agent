import { describe, expect, it } from "vitest";
import { AesGcmTokenVault } from "../src/security/token-vault.js";
import { userA, userB } from "./fixtures.js";

describe("token vault", () => {
  it("encrypts tokens and binds ciphertext to the owning user", async () => {
    const vault = new AesGcmTokenVault(new Uint8Array(32).fill(9));
    const ciphertext = await vault.encrypt("lip_secret", { userId: userA });
    expect(ciphertext).not.toContain("lip_secret");
    await expect(vault.decrypt(ciphertext, { userId: userA })).resolves.toBe("lip_secret");
    await expect(vault.decrypt(ciphertext, { userId: userB })).rejects.toThrow();
  });

  it("rejects invalid keys and envelopes", async () => {
    expect(() => new AesGcmTokenVault(new Uint8Array(16))).toThrow(/32 bytes/u);
    const vault = new AesGcmTokenVault(new Uint8Array(32).fill(9));
    await expect(vault.decrypt("{}", { userId: userA })).rejects.toThrow(/envelope/u);
  });
});
