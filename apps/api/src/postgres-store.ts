import postgres from "postgres";
import type { AuditRecord } from "@chess-agent/agent-tools";
import type { EngineAnalysis } from "@chess-agent/engine";
import type { PlatformEvent } from "@chess-agent/event-protocol";
import type { PuzzleProgressState } from "@chess-agent/puzzle";
import type { ReviewArtifact, StoredReviewJob } from "@chess-agent/review";
import type { GameId, Job, SessionId, UserId } from "@chess-agent/shared-types";
import type { ChessComProfile } from "./chesscom.js";
import type { FileStateStore, StateFile, StoredAgentState } from "./file-store.js";
import type { Meetup } from "./meetups.js";
import type { Post, Summary } from "./community.js";

type Bucket = Exclude<keyof StateFile, "version">;
type ProductStore = Omit<FileStateStore, "snapshot">;

/** One row per object, with atomic updates for bounded event streams. */
export class PostgresStore implements ProductStore {
  private readonly sql: postgres.Sql;
  #eventWrites: Promise<void> = Promise.resolve();

  constructor(url: string) {
    this.sql = postgres(url, {
      max: 5, connect_timeout: 5, idle_timeout: 30, onnotice: () => undefined,
      connection: { statement_timeout: 15000, application_name: "chess-agent" }
    });
  }

  async initialize(legacy: FileStateStore): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(64771820)`;
      await tx`CREATE TABLE IF NOT EXISTS chess_schema (
        version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
      )`;
      const applied = await tx`SELECT version FROM chess_schema WHERE version = 1`;
      if (applied.length) return;
      await tx`CREATE TABLE IF NOT EXISTS chess_state (
        bucket text NOT NULL, id text NOT NULL, data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (bucket, id)
      )`;
      await tx`CREATE INDEX IF NOT EXISTS chess_pending_reviews ON chess_state ((data->'job'->>'status'))
        WHERE bucket = 'reviewJobs'`;
      // The import and the version marker commit together. Never re-import deleted credentials.
      const snapshot = await legacy.snapshot();
      for (const [bucket, value] of Object.entries(snapshot)) {
        if (bucket === "version" || value === undefined) continue;
        const records = bucket === "auditRecords" || bucket === "puzzleProgress" ? { all: value } : value;
        await tx`INSERT INTO chess_state (bucket, id, data)
          SELECT ${bucket}, key, value FROM jsonb_each(${JSON.stringify(records)}::text::jsonb)
          ON CONFLICT DO NOTHING`;
      }
      await tx`INSERT INTO chess_schema(version) VALUES (1)`;
    });
  }

  async close() { await this.#eventWrites; await this.sql.end({ timeout: 3 }); }

  async listPosts() {
    const rows = await this.sql`SELECT data - 'comments' AS summary FROM chess_state WHERE bucket = 'communityPosts'`;
    return rows.map(({ summary }) => summary as Summary);
  }

  getPost(id: string) { return this.#get<Post>("communityPosts", id); }

  async insertPost(post: Post) {
    await this.sql`INSERT INTO chess_state(bucket, id, data)
      VALUES ('communityPosts', ${post.id}, ${JSON.stringify(post)}::text::jsonb)`;
  }

  async changePost(id: string, update: (post: Post | undefined) => Post | undefined): Promise<Post | undefined> {
    return this.sql.begin(async (tx) => {
      const [row] = await tx`SELECT data FROM chess_state WHERE bucket = 'communityPosts' AND id = ${id} FOR UPDATE`;
      const next = update(row?.data as Post | undefined);
      if (!next) {
        await tx`DELETE FROM chess_state WHERE bucket = 'communityPosts' AND id = ${id}`;
      } else {
        await tx`UPDATE chess_state SET data = ${JSON.stringify(next)}::text::jsonb, updated_at = now()
          WHERE bucket = 'communityPosts' AND id = ${id}`;
      }
      return next;
    });
  }

  async listMeetups(since: string) {
    const rows = await this.sql`SELECT data FROM chess_state
      WHERE bucket = 'meetups' AND data->'details'->>'startsAt' >= ${since}`;
    return rows.map(({ data }) => data as Meetup);
  }

  async insertMeetup(item: Meetup) {
    await this.sql`INSERT INTO chess_state(bucket, id, data)
      VALUES ('meetups', ${item.details.id}, ${JSON.stringify(item)}::text::jsonb)`;
  }

  async changeMeetup(id: string, update: (item: Meetup | undefined) => Meetup): Promise<Meetup> {
    return this.sql.begin(async (tx) => {
      // Keep the capacity check and approval in one row lock, even across API processes.
      const [row] = await tx`SELECT data FROM chess_state WHERE bucket = 'meetups' AND id = ${id} FOR UPDATE`;
      const next = update(row?.data as Meetup | undefined);
      await tx`UPDATE chess_state SET data = ${JSON.stringify(next)}::text::jsonb, updated_at = now()
        WHERE bucket = 'meetups' AND id = ${id}`;
      return next;
    });
  }

  async #get<T>(bucket: Bucket, id: string): Promise<T | undefined> {
    const [row] = await this.sql`SELECT data FROM chess_state WHERE bucket = ${bucket} AND id = ${id}`;
    return row?.data as T | undefined;
  }

  async #set(bucket: Bucket, id: string, value: unknown): Promise<void> {
    if (value === undefined) {
      await this.sql`DELETE FROM chess_state WHERE bucket = ${bucket} AND id = ${id}`;
      return;
    }
    await this.sql`INSERT INTO chess_state (bucket, id, data) VALUES (${bucket}, ${id}, ${JSON.stringify(value)}::text::jsonb)
      ON CONFLICT (bucket, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`;
  }

  async #append(bucket: "sessionEvents" | "auditRecords", id: string, value: unknown, limit: number) {
    await this.sql`INSERT INTO chess_state (bucket, id, data) VALUES (${bucket}, ${id}, ${JSON.stringify([value])}::text::jsonb)
      ON CONFLICT (bucket, id) DO UPDATE SET data = (
        CASE WHEN jsonb_array_length(chess_state.data) >= ${limit} THEN chess_state.data - 0
             ELSE chess_state.data END
      ) || EXCLUDED.data, updated_at = now()`;
  }

  get(key: string) { return this.#get<string>("encryptedRecords", key); }
  set(key: string, value: string) { return this.#set("encryptedRecords", key, value); }
  delete(key: string) { return this.#set("encryptedRecords", key, undefined); }
  getChessComProfile(user: UserId) { return this.#get<ChessComProfile>("chessComProfiles", user); }
  setChessComProfile(user: UserId, value?: ChessComProfile) { return this.#set("chessComProfiles", user, value); }
  load(user: UserId, id: SessionId) { return this.#get<StoredAgentState>("agentStates", `${user}:${id}`); }
  save(user: UserId, state: StoredAgentState) { return this.#set("agentStates", `${user}:${state.session.id}`, state); }
  loadPuzzleProgress() { return this.#get<PuzzleProgressState>("puzzleProgress", "all"); }
  savePuzzleProgress(progress: PuzzleProgressState) { return this.#set("puzzleProgress", "all", progress); }
  async loadSessionEvents(): Promise<Record<string, readonly PlatformEvent[]>> {
    const rows = await this.sql`SELECT id, data FROM chess_state WHERE bucket = 'sessionEvents'`;
    return Object.fromEntries(rows.map(({ id, data }) => [id, data]));
  }
  saveEvent(event: PlatformEvent) {
    const write = this.#eventWrites.then(() => this.#append("sessionEvents", event.sessionId, event, 1000));
    this.#eventWrites = write.catch(() => console.error("Could not persist session event"));
    return write;
  }
  write(record: AuditRecord) { return this.#append("auditRecords", "all", record, 10000); }
  getAnalysis(key: string) { return this.#get<EngineAnalysis>("engineCache", key); }
  setAnalysis(key: string, analysis: EngineAnalysis) { return this.#set("engineCache", key, analysis); }
  getReview(id: string) { return this.#get<ReviewArtifact>("reviews", id); }
  saveReview(review: ReviewArtifact) { return this.#set("reviews", review.id, review); }
  getReviewJob(id: string) { return this.#get<StoredReviewJob>("reviewJobs", id); }
  saveReviewJob(id: string, owner: UserId, job: Job<ReviewArtifact>, gameId?: GameId, imported?: StoredReviewJob["imported"]) {
    return this.#set("reviewJobs", id, { owner, job, gameId, ...(imported ? { imported } : {}) });
  }
  async pendingReviewJobs(): Promise<StoredReviewJob[]> {
    const rows = await this.sql`SELECT data FROM chess_state WHERE bucket = 'reviewJobs'
      AND data ? 'gameId' AND data->'job'->>'status' IN ('queued', 'running')`;
    return rows.map(({ data }) => data as StoredReviewJob);
  }
}
