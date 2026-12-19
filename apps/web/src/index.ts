import type { PlatformEvent, ReviewMomentEvent, ReviewPositionEvent } from "@chess-agent/event-protocol";

export interface AgentRunResponse {
  readonly sessionId: string;
  readonly result: {
    readonly message: string;
    readonly actions: readonly { readonly type: string; readonly resourceId?: string }[];
  };
}

export interface ReviewSelection {
  readonly jobId: string;
  readonly ply?: number;
  readonly variationStep?: number;
}

export function runAgent(message: string, sessionId?: string, review?: ReviewSelection): Promise<AgentRunResponse> {
  return requestJson("/v1/agent/runs", { message, sessionId, review });
}

export async function loadEventSnapshot(sessionId: string, after = 0): Promise<readonly PlatformEvent[]> {
  const response = await fetch(`/v1/sessions/${encodeURIComponent(sessionId)}/events/snapshot?after=${after}`);
  if (!response.ok) throw new Error(await apiError(response));
  const body = await response.json() as { events?: unknown };
  return Array.isArray(body.events) ? body.events as PlatformEvent[] : [];
}

export async function analyzePosition(fen: string): Promise<Omit<ReviewPositionEvent, "ply">> {
  const response = await fetch("/v1/analysis/position", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fen })
  });
  if (!response.ok) throw new Error(await apiError(response));
  return await response.json() as Omit<ReviewPositionEvent, "ply">;
}

export interface PuzzleMoveResponse {
  readonly correct: boolean;
  readonly complete: boolean;
  readonly fen: string;
  readonly opponentMove?: string;
  readonly message: string;
}

export async function submitPuzzleMove(puzzleId: string, move: string): Promise<PuzzleMoveResponse> {
  const response = await fetch(`/v1/puzzles/${encodeURIComponent(puzzleId)}/moves`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ move })
  });
  if (!response.ok) throw new Error(await apiError(response));
  return await response.json() as PuzzleMoveResponse;
}

export async function subscribeEvents(
  sessionId: string,
  onEvent: (event: PlatformEvent) => void,
  signal: AbortSignal,
  after = 0
): Promise<void> {
  const response = await fetch(`/v1/sessions/${encodeURIComponent(sessionId)}/events?after=${after}`, {
    headers: { accept: "text/event-stream" },
    signal
  });
  if (!response.ok || response.body === null) throw new Error(await apiError(response));
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const data = frame.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
      if (data !== undefined) onEvent(JSON.parse(data) as PlatformEvent);
    }
  }
}

export function fenToBoard(fen: string): string[][] {
  const ranks = fen.split(" ")[0]?.split("/") ?? [];
  if (ranks.length !== 8) throw new TypeError("Invalid FEN");
  return ranks.map((rank) => {
    const squares: string[] = [];
    for (const token of rank) {
      if (/\d/.test(token)) squares.push(...Array.from({ length: Number(token) }, () => ""));
      else squares.push(token);
    }
    if (squares.length !== 8) throw new TypeError("Invalid FEN rank");
    return squares;
  });
}

async function apiError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: { message?: string } };
    return body.error?.message ?? `Request failed (${response.status})`;
  } catch {
    return `Request failed (${response.status})`;
  }
}

export interface GameView {
  readonly id: string;
  readonly mode: "computer" | "human";
  readonly variant: string;
  readonly status: string;
  readonly result: string;
  readonly fen: string;
  readonly revision: number;
  readonly moves: readonly { readonly san: string; readonly uci: string }[];
  readonly orientation: "white" | "black";
  readonly drawOffer?: "white" | "black" | null;
  readonly clock?: {
    readonly whiteMs: number;
    readonly blackMs: number;
    readonly running: "white" | "black" | null;
  };
  readonly sessionId?: string;
}

export interface PuzzleSummary {
  readonly id: string;
  readonly initialFen: string;
  readonly rating: number;
  readonly themes: readonly string[];
}

export interface ReviewJob {
  readonly id: string;
  readonly progress: number;
  readonly status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  readonly error?: { readonly message: string };
  readonly result?: {
    readonly criticalMoments: readonly ReviewMomentEvent[];
    readonly positions: readonly ReviewPositionEvent[];
  };
}

export interface OpeningLesson {
  readonly id: string;
  readonly eco: string;
  readonly name: string;
  readonly nameZh?: string;
  readonly summary: string;
  readonly summaryZh?: string;
  readonly positions: readonly { readonly fen: string; readonly san?: string; readonly uci?: string }[];
}

export interface NewsStory {
  readonly title: string;
  readonly source: string;
  readonly publishedAt: string;
  readonly url: string;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function requestJson<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    ...(body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }),
    ...(signal === undefined ? {} : { signal })
  });
  if (!response.ok) throw new ApiError(response.status, await apiError(response));
  return await response.json() as T;
}
