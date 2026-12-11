import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

describe("PostgreSQL migration", () => {
  let database: PGlite | undefined;

  afterEach(async () => {
    await database?.close();
    database = undefined;
  });

  it("applies cleanly and enforces active Lichess account ownership", async () => {
    database = new PGlite();
    const migration = await readFile(new URL("../migrations/001_initial.sql", import.meta.url), "utf8");
    await database.exec(migration);
    await database.query(`
      INSERT INTO lichess_credentials (
        user_id, lichess_user_id, username, encrypted_access_token,
        granted_scopes, connected_at
      ) VALUES ('user-a', 'alice', 'Alice', 'encrypted-a', ARRAY[]::text[], now())
    `);
    await expect(database.query(`
      INSERT INTO lichess_credentials (
        user_id, lichess_user_id, username, encrypted_access_token,
        granted_scopes, connected_at
      ) VALUES ('user-b', 'alice', 'Alice', 'encrypted-b', ARRAY[]::text[], now())
    `)).rejects.toThrow();
    await database.query("UPDATE lichess_credentials SET revoked_at = now() WHERE user_id = 'user-a'");
    await expect(database.query(`
      INSERT INTO lichess_credentials (
        user_id, lichess_user_id, username, encrypted_access_token,
        granted_scopes, connected_at
      ) VALUES ('user-b', 'alice', 'Alice', 'encrypted-b', ARRAY[]::text[], now())
    `)).resolves.toBeDefined();
  }, 15_000);

  it("supports atomic one-time OAuth state consumption", async () => {
    database = new PGlite();
    const migration = await readFile(new URL("../migrations/001_initial.sql", import.meta.url), "utf8");
    await database.exec(migration);
    await database.query(`
      INSERT INTO lichess_oauth_states (
        state_hash, user_id, encrypted_code_verifier, requested_scopes,
        redirect_after_connect, expires_at
      ) VALUES ('hash', 'user-a', 'encrypted', ARRAY[]::text[], '/', now() + interval '1 minute')
    `);
    const first = await database.query(`
      UPDATE lichess_oauth_states SET consumed_at = now()
      WHERE state_hash = 'hash' AND consumed_at IS NULL AND expires_at > now()
      RETURNING state_hash
    `);
    const second = await database.query(`
      UPDATE lichess_oauth_states SET consumed_at = now()
      WHERE state_hash = 'hash' AND consumed_at IS NULL AND expires_at > now()
      RETURNING state_hash
    `);
    expect(first.rows).toHaveLength(1);
    expect(second.rows).toHaveLength(0);
  }, 15_000);
});
