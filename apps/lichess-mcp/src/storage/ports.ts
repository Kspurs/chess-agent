import type { LichessCredential, OAuthStateRecord, UserId } from "../domain/types.js";

export interface OAuthStateStore {
  put(record: OAuthStateRecord): Promise<void>;
  consume(stateHash: string, now: Date): Promise<OAuthStateRecord | undefined>;
  deleteExpired(now: Date): Promise<number>;
}

export interface LichessCredentialRepository {
  findByUserId(userId: UserId): Promise<LichessCredential | undefined>;
  upsert(userId: UserId, credential: LichessCredential): Promise<void>;
  revoke(userId: UserId, revokedAt: Date): Promise<boolean>;
}

export interface AuditRecord {
  readonly requestId: string;
  readonly userId: UserId;
  readonly action: string;
  readonly target?: string;
  readonly outcome: "allowed" | "denied" | "failed";
  readonly occurredAt: Date;
}

export interface AuditRepository {
  append(record: AuditRecord): Promise<void>;
}

export interface Repositories {
  readonly oauthStates: OAuthStateStore;
  readonly lichessCredentials: LichessCredentialRepository;
  readonly audit: AuditRepository;
  close(): Promise<void>;
}
