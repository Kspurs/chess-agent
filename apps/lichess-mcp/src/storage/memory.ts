import type { LichessCredential, OAuthStateRecord, UserId } from "../domain/types.js";
import type { AuditRecord, Repositories } from "./ports.js";

/** Deterministic development/test adapter. Production uses PostgreSQL. */
export class MemoryRepositories implements Repositories {
  readonly oauthStateValues = new Map<string, OAuthStateRecord>();
  readonly credentialValues = new Map<UserId, LichessCredential>();
  readonly auditValues: AuditRecord[] = [];

  readonly oauthStates = {
    put: async (record: OAuthStateRecord): Promise<void> => {
      this.oauthStateValues.set(record.stateHash, record);
    },
    consume: async (stateHash: string, now: Date): Promise<OAuthStateRecord | undefined> => {
      const record = this.oauthStateValues.get(stateHash);
      if (record === undefined || record.consumedAt !== undefined || record.expiresAt <= now) return undefined;
      const consumed = { ...record, consumedAt: now };
      this.oauthStateValues.set(stateHash, consumed);
      return consumed;
    },
    deleteExpired: async (now: Date): Promise<number> => {
      let deleted = 0;
      for (const [key, value] of this.oauthStateValues) {
        if (value.expiresAt <= now) {
          this.oauthStateValues.delete(key);
          deleted += 1;
        }
      }
      return deleted;
    }
  };

  readonly lichessCredentials = {
    findByUserId: async (userId: UserId): Promise<LichessCredential | undefined> => this.credentialValues.get(userId),
    upsert: async (userId: UserId, credential: LichessCredential): Promise<void> => {
      for (const [owner, existing] of this.credentialValues) {
        if (owner !== userId && existing.revokedAt === undefined && existing.lichessUserId === credential.lichessUserId) {
          throw new Error("This Lichess account is already connected to another user");
        }
      }
      this.credentialValues.set(userId, credential);
    },
    revoke: async (userId: UserId, revokedAt: Date): Promise<boolean> => {
      const existing = this.credentialValues.get(userId);
      if (existing === undefined || existing.revokedAt !== undefined) return false;
      this.credentialValues.set(userId, { ...existing, revokedAt });
      return true;
    }
  };

  readonly audit = {
    append: async (record: AuditRecord): Promise<void> => {
      this.auditValues.push(record);
    }
  };

  async close(): Promise<void> {}
}
