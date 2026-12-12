import { afterEach, describe, expect, it, vi } from "vitest";
import { matchOpponent } from "./matchmaking.js";

const options = { minutes: 10, increment: 5, rated: true };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Lichess matchmaking", () => {
  it("renews a waiting seek and returns the matched game", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "seek1", status: "waiting" }))
      .mockResolvedValueOnce(Response.json({ status: "waiting" }))
      .mockResolvedValueOnce(Response.json({ status: "matched", gameId: "game" }));
    vi.stubGlobal("fetch", fetch);
    const pending = matchOpponent(options, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2500);
    await expect(pending).resolves.toBe("game");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/v1/seeks", "/v1/seeks/seek1", "/v1/seeks/seek1"]);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual(options);
  });

  it.each([
    [{ status: "cancelled" }, undefined],
    [{ status: "matched", gameId: "race" }, "race"]
  ])("releases a seek cancelled during creation and handles %j", async (result, gameId) => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ id: "seek2" })).mockResolvedValueOnce(Response.json(result));
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const pending = matchOpponent(options, controller.signal);
    controller.abort();
    await expect(pending).resolves.toBe(gameId);
    expect(fetch).toHaveBeenLastCalledWith("/v1/seeks/seek2/cancel", expect.objectContaining({ method: "POST" }));
  });
});
