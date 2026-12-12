import { requestJson } from "./index.js";

type Seek = { status: "waiting" | "cancelled" | "failed" | "expired" } | { status: "matched"; gameId: string };

function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 1200);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function matchOpponent(
  settings: { minutes: number; increment: number; rated: boolean }, signal: AbortSignal
): Promise<string | undefined> {
  // Keep the ID even when the user cancels during creation, so we can release the lease.
  const { id } = await requestJson<{ id: string }>("/v1/seeks", settings);
  const path = "/v1/seeks/" + encodeURIComponent(id);
  try {
    while (!signal.aborted) {
      await waitForPoll(signal);
      if (signal.aborted) break;
      const result = await requestJson<Seek>(path, undefined, signal);
      if (result.status === "matched") return result.gameId;
      if (result.status !== "waiting") throw new Error("Matchmaking ended. Please try again.");
    }
  } catch (error) {
    if (!signal.aborted) {
      await requestJson(path + "/cancel", {}).catch(() => undefined);
      throw error;
    }
  }
  const result = await requestJson<Seek>(path + "/cancel", {});
  return result.status === "matched" ? result.gameId : undefined;
}
