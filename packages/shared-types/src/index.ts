export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type UserId = Brand<string, "UserId">;
export type SessionId = Brand<string, "SessionId">;
export type ConversationId = Brand<string, "ConversationId">;
export type GameId = Brand<string, "GameId">;
export type ReviewId = Brand<string, "ReviewId">;
export type PuzzleId = Brand<string, "PuzzleId">;
export type JobId = Brand<string, "JobId">;
export type EventId = Brand<string, "EventId">;

export const communityTopics = ["综合讨论", "开局研究", "战术训练", "对局复盘", "赛事交流", "同城棋友"] as const;
export type Topic = typeof communityTopics[number];
export interface ContributionView {
  id: string;
  author: string;
  mine: boolean;
  createdAt: string;
  text: string;
  score: number;
  vote: -1 | 0 | 1;
}
export interface PostView extends ContributionView {
  title: string;
  topic: Topic;
  commentCount: number;
  saved: boolean;
}
export interface CommentView extends ContributionView {
  parentId: string | null;
  replyTo: string;
  depth: number;
  deleted: boolean;
}
export interface ThreadView extends PostView {
  comments: CommentView[];
}
export interface CommunityFeed {
  items: PostView[];
  more: boolean;
  viewer: string | null;
  topics: readonly Topic[];
}

export interface MeetupView {
  id: string;
  kind: "casual" | "tournament";
  title: string;
  city: string;
  venue: string;
  /** Local wall time, YYYY-MM-DDTHH:mm, Asia/Shanghai. */
  startsAt: string;
  hostName: string;
  capacity: number;
  timeControl: string;
  format?: "swiss" | "roundRobin" | "knockout";
  rounds?: number;
  notes: string;
  confirmed: number;
  status: "cancelled" | "started" | "full" | "open";
  role: "host" | "pending" | "approved" | "visitor";
  contact?: string;
  applicants?: { ticket: string; name: string; approved: boolean }[];
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function parseId<T extends string>(value: unknown, name: string): Brand<string, T> {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    throw new TypeError(`${name} must be 1-128 URL-safe characters`);
  }
  return value as Brand<string, T>;
}

export interface PageRequest {
  readonly cursor?: string;
  readonly limit: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface Job<T> {
  readonly id: JobId;
  readonly status: JobStatus;
  readonly progress: number;
  readonly result?: T;
  readonly error?: ApiError;
}

export interface DeepReview {
  side: "白方" | "黑方";
  result: string;
  summary: string;
  phases: { label: string; accuracy: number | null; count: number }[];
  moments: {
    ply: number;
    move: string;
    mine: boolean;
    label: string;
    best: string;
    before: string;
    after: string;
    explanation: string;
    line: string;
  }[];
  history: string;
  training: string;
  ai: boolean;
}

export interface DeepReviewJob extends Job<DeepReview> {
  stage: string;
}

export type StrengthProvider = "lichess" | "chesscom";
export type StrengthSkill = "opening" | "middlegame" | "endgame" | "tactics" | "defense" | "conversion";

export interface StrengthDimension {
  key: StrengthSkill;
  label: string;
  score: number | null;
  samples: number;
  mistakeGames?: number;
  description: string;
  advice: string;
  example?: {
    url: string;
    opponent: string;
    color: "white" | "black";
    moveNumber: number;
    played: string;
    best: string;
    fenBefore: string;
    bestUci: string;
  };
}

export interface StrengthReport {
  provider: StrengthProvider;
  username: string;
  generatedAt: string;
  firstGameAt: string;
  lastGameAt: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  positions: number;
  depth: number;
  overall: number | null;
  dimensions: StrengthDimension[];
}

export interface StrengthJob extends Job<StrengthReport> {
  provider: StrengthProvider;
  username: string;
  processed: number;
  total: number;
}

export type ApiErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "INTERNAL";

export interface ApiError {
  readonly code: ApiErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface UserPreferences {
  readonly notation: "san" | "uci";
  readonly explanationDetail: "brief" | "standard" | "deep";
  readonly boardOrientation: "white" | "black" | "auto";
  readonly locale: string;
}

export function normalizePageRequest(input: Partial<PageRequest> = {}): PageRequest {
  const limit = input.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("page limit must be an integer from 1 to 100");
  }
  return input.cursor === undefined ? { limit } : { cursor: input.cursor, limit };
}

export function isJobStatus(value: unknown): value is JobStatus {
  return ["queued", "running", "succeeded", "failed", "cancelled"].includes(String(value));
}

