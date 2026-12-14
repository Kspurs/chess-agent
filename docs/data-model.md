# Data model

In Compose the product API uses PostgreSQL. Native development defaults to
the JSON file. The first PostgreSQL startup takes an advisory transaction lock,
creates `chess_schema` and `chess_state`, imports the existing file and records
schema version 1 in the same transaction. Subsequent starts skip the import.

`chess_state` is keyed by `(bucket, id)` with a JSONB payload and timestamp.
Each credential, profile, conversation, engine cache entry, review and review
job has a separate row. Session events retain the latest 1,000 per session.
Puzzle progress and the last 10,000 audit records each use one aggregate row.
Pending review records include the owner, game ID and job progress for restart
recovery. Redis holds a 60-second sliding limit per hashed user ID.

For the proposed WeChat account, personal profile, login streak and video history
schema, see [会员数据库设计（中文）](member-database-zh.md). It is an executable
design draft, not part of the version 1 startup migration.

## Other proposed normalized aggregates

The following tables describe a possible future schema. The separate
Lichess MCP service already has its own PostgreSQL migrations.

| Aggregate | Important fields | Retention/relationship |
|---|---|---|
| `conversations` | id, user_id, created_at | Owns ordered visible messages |
| `sessions` | id, user_id, mode, active resource IDs, expires_at | Ephemeral projection, Redis-backed |
| `games` | id, provider, provider_game_id, players, result, PGN | Immutable completed history |
| `analysis_jobs` | id, position hash, engine config, status | Queue state with bounded retention |
| `reviews` | id, game_id, engine provenance, generated_at | Owns critical moments |
| `critical_moments` | review_id, ply, FEN, loss, class, themes, verified PV | Immutable grounding evidence |
| `puzzles` | id, FEN, encrypted/isolated solution, rating, themes, source, license | Dataset provenance required |
| `puzzle_attempts` | user_id, puzzle_id, result, hints, rating delta | Learning history |
| `audit_events` | request_id, call_id, user_id, tool, result code, timestamp | No tool secrets or raw prompts |

Games and review evidence are append-only. Mutable session state references their
IDs and never replaces them. Engine cache keys contain FEN plus depth, MultiPV,
engine version, and options. Generated explanations store provenance to a review
and prompt/model version; they are not authoritative analysis.

Indexes are required on provider game IDs, user timelines, active job status,
position cache hashes, review/game foreign keys, and puzzle rating/themes. Database
migrations are forward-only and tested against a restored backup before deployment.

