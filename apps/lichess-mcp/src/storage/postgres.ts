import postgres, { type Sql } from "postgres";
import type { LichessCredential, OAuthStateRecord, UserId } from "../domain/types.js";
import type { AuditRecord, Repositories } from "./ports.js";

interface OAuthStateRow {
  state_hash: string;
  user_id: UserId;
  encrypted_code_verifier: string;
  requested_scopes: string[];
  redirect_after_connect: string;
  expires_at: Date;
  consumed_at: Date | null;
}

interface CredentialRow {
  user_id: UserId;
  lichess_user_id: string;
  username: string;
  encrypted_access_token: string;
  granted_scopes: string[];
  connected_at: Date;
  revoked_at: Date | null;
}

export class PostgresRepositories implements Repositories {
  constructor(private readonly sql: Sql) {}

  readonly oauthStates = {
    put: async (record: OAuthStateRecord): Promise<void> => {
      await this.sql`
        INSERT INTO lichess_oauth_states (
          state_hash, user_id, encrypted_code_verifier, requested_scopes,
          redirect_after_connect, expires_at, consumed_at
        ) VALUES (
          ${record.stateHash}, ${record.userId}, ${record.encryptedCodeVerifier},
          ${this.sql.array([...record.requestedScopes])}::text[], ${record.redirectAfterConnect},
          ${record.expiresAt}, ${record.consumedAt ?? null}
        )
      `;
    },
    consume: async (stateHash: string, now: Date): Promise<OAuthStateRecord | undefined> => {
      const rows = await this.sql<OAuthStateRow[]>`
        UPDATE lichess_oauth_states
        SET consumed_at = ${now}
        WHERE state_hash = ${stateHash}
          AND consumed_at IS NULL
          AND expires_at > ${now}
        RETURNING *
      `;
      return rows[0] === undefined ? undefined : mapOAuthState(rows[0]);
    },
    deleteExpired: async (now: Date): Promise<number> => {
      const result = await this.sql`DELETE FROM lichess_oauth_states WHERE expires_at <= ${now}`;
      return result.count;
    }
  };

  readonly lichessCredentials = {
    findByUserId: async (userId: UserId): Promise<LichessCredential | undefined> => {
      const rows = await this.sql<CredentialRow[]>`
        SELECT * FROM lichess_credentials WHERE user_id = ${userId} AND revoked_at IS NULL
      `;
      return rows[0] === undefined ? undefined : mapCredential(rows[0]);
    },
    upsert: async (userId: UserId, credential: LichessCredential): Promise<void> => {
      await this.sql`
        INSERT INTO lichess_credentials (
          user_id, lichess_user_id, username, encrypted_access_token,
          granted_scopes, connected_at, revoked_at
        ) VALUES (
          ${userId}, ${credential.lichessUserId}, ${credential.username},
          ${credential.encryptedAccessToken}, ${this.sql.array([...credential.grantedScopes])}::text[],
          ${credential.connectedAt}, ${credential.revokedAt ?? null}
        )
        ON CONFLICT (user_id) DO UPDATE SET
          lichess_user_id = EXCLUDED.lichess_user_id,
          username = EXCLUDED.username,
          encrypted_access_token = EXCLUDED.encrypted_access_token,
          granted_scopes = EXCLUDED.granted_scopes,
          connected_at = EXCLUDED.connected_at,
          revoked_at = EXCLUDED.revoked_at
      `;
    },
    revoke: async (userId: UserId, revokedAt: Date): Promise<boolean> => {
      const result = await this.sql`
        UPDATE lichess_credentials SET revoked_at = ${revokedAt}
        WHERE user_id = ${userId} AND revoked_at IS NULL
      `;
      return result.count > 0;
    }
  };

  readonly audit = {
    append: async (record: AuditRecord): Promise<void> => {
      await this.sql`
        INSERT INTO mcp_audit_log (request_id, user_id, action, target, outcome, occurred_at)
        VALUES (
          ${record.requestId}, ${record.userId}, ${record.action}, ${record.target ?? null},
          ${record.outcome}, ${record.occurredAt}
        )
      `;
    }
  };

  async close(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }
}

export function createPostgresRepositories(databaseUrl: string): PostgresRepositories {
  return new PostgresRepositories(postgres(databaseUrl, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: true
  }));
}

function mapOAuthState(row: OAuthStateRow): OAuthStateRecord {
  return {
    stateHash: row.state_hash,
    userId: row.user_id,
    encryptedCodeVerifier: row.encrypted_code_verifier,
    requestedScopes: row.requested_scopes,
    redirectAfterConnect: row.redirect_after_connect,
    expiresAt: row.expires_at,
    ...(row.consumed_at === null ? {} : { consumedAt: row.consumed_at })
  };
}

function mapCredential(row: CredentialRow): LichessCredential {
  return {
    lichessUserId: row.lichess_user_id,
    username: row.username,
    encryptedAccessToken: row.encrypted_access_token,
    grantedScopes: row.granted_scopes,
    connectedAt: row.connected_at,
    ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at })
  };
}
