-- Initial PostgreSQL schema for the single-replica MVP.
CREATE TABLE lichess_oauth_states (
  state_hash text PRIMARY KEY,
  user_id text NOT NULL,
  encrypted_code_verifier text NOT NULL,
  requested_scopes text[] NOT NULL,
  redirect_after_connect text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE lichess_credentials (
  user_id text PRIMARY KEY,
  lichess_user_id text NOT NULL,
  username text NOT NULL,
  encrypted_access_token text NOT NULL,
  granted_scopes text[] NOT NULL,
  connected_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE UNIQUE INDEX lichess_credentials_active_account_idx
  ON lichess_credentials (lichess_user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX lichess_oauth_states_expiry_idx ON lichess_oauth_states (expires_at);

CREATE TABLE mcp_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id text NOT NULL,
  user_id text NOT NULL,
  action text NOT NULL,
  target text,
  outcome text NOT NULL CHECK (outcome IN ('allowed', 'denied', 'failed')),
  occurred_at timestamptz NOT NULL
);

CREATE INDEX mcp_audit_log_user_time_idx ON mcp_audit_log (user_id, occurred_at DESC);
