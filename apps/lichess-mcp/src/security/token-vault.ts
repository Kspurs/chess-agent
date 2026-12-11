import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface TokenVault {
  encrypt(plaintext: string, context: { readonly userId: string }): Promise<string>;
  decrypt(ciphertext: string, context: { readonly userId: string }): Promise<string>;
}

interface Envelope {
  readonly version: 1;
  readonly iv: string;
  readonly ciphertext: string;
  readonly tag: string;
}

export class AesGcmTokenVault implements TokenVault {
  readonly #key: Buffer;

  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw new RangeError("Token encryption key must contain exactly 32 bytes");
    this.#key = Buffer.from(key);
  }

  async encrypt(plaintext: string, context: { readonly userId: string }): Promise<string> {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(context.userId, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const envelope: Envelope = {
      version: 1,
      iv: iv.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      tag: cipher.getAuthTag().toString("base64url")
    };
    return JSON.stringify(envelope);
  }

  async decrypt(encoded: string, context: { readonly userId: string }): Promise<string> {
    const envelope = parseEnvelope(encoded);
    const decipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(envelope.iv, "base64url"));
    decipher.setAAD(Buffer.from(context.userId, "utf8"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64url")),
      decipher.final()
    ]).toString("utf8");
  }
}

function parseEnvelope(value: string): Envelope {
  const parsed: unknown = JSON.parse(value);
  if (
    typeof parsed !== "object" || parsed === null ||
    (parsed as Record<string, unknown>).version !== 1 ||
    typeof (parsed as Record<string, unknown>).iv !== "string" ||
    typeof (parsed as Record<string, unknown>).ciphertext !== "string" ||
    typeof (parsed as Record<string, unknown>).tag !== "string"
  ) {
    throw new Error("Encrypted token envelope is invalid");
  }
  return parsed as unknown as Envelope;
}
