import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import { describe, expect, it, vi } from "vitest";

const read = (file) => readFileSync(new URL("../apps/miniprogram/" + file + ".js", import.meta.url), "utf8");

function loadPage(name, wx, api) {
  let page;
  runInNewContext(read("pages/" + name + "/index"), {
    wx, require: () => ({ api }),
    Page(definition) {
      page = { ...definition, setData(values) { Object.assign(this.data, values); } };
    }
  });
  return page;
}

describe("mini program coaching", () => {
  it("carries the selected step through navigation and clears it when returning to the game", async () => {
    const api = vi.fn(async () => ({ sessionId: "chat", result: { message: "answer" } }));
    const wx = { navigateTo: vi.fn() };
    const review = loadPage("review", wx, api);
    review.game = { moves: [{ uci: "e2e4" }] };
    review.jobId = "job";
    review.artifact = { positions: [{ ply: 0, fen: "start" }] };
    review.data.moments = [{ ply: 1, fenBefore: "start" }];
    review.lines = [{ ply: 1, positions: [{ fen: "variation", uci: "d2d4", san: "d4" }] }];
    review.chooseMoment({ currentTarget: { dataset: { ply: 1 } } });
    for (const delta of [1, -1]) {
      review.stepVariation({ currentTarget: { dataset: { delta } } });
      review.ask();
      const url = new URL(wx.navigateTo.mock.lastCall[0].url, "https://app.test");
      const coach = loadPage("coach", wx, api);
      coach.onLoad(Object.fromEntries(url.searchParams));
      coach.input({ detail: { value: "Why?" } });
      await coach.send();
      expect(review.data.fen).toBe(delta === 1 ? "variation" : "start");
      expect(api.mock.lastCall[1].review).toEqual({ jobId: "job", ply: 0, ...(delta === 1 ? { variationStep: 1 } : {}) });
    }
  });

  it("uses the server budget plus headroom for new and restored sessions", async () => {
    const storage = new Map();
    const wx = {
      getStorageSync: (key) => storage.get(key), setStorage: ({ key, data }) => storage.set(key, data),
      login: vi.fn(({ success }) => success({ code: "code" })),
      request: vi.fn(({ url, success }) => success({
        statusCode: 200, data: url.endsWith("/session") ? { token: "test", agentTimeoutMs: 350000 } : {}
      }))
    };
    for (let i = 0; i < 2; i++) {
      const module = {};
      runInNewContext(read("lib/api"), { wx, module, require: () => ({ apiBaseUrl: "https://api.test" }) });
      await module.exports.api("/v1/agent/runs", {});
      expect(wx.request.mock.lastCall[0].timeout).toBe(380000);
      await module.exports.api("/v1/connection");
      expect(wx.request.mock.lastCall[0].timeout).toBe(15000);
    }
    expect(wx.login).toHaveBeenCalledOnce();
  });
});
