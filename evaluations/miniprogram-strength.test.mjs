import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = (file) => readFileSync(new URL("../apps/miniprogram/pages/strength/" + file + ".js", import.meta.url), "utf8");
const endpoint = "/v1/analysis/strength";
const job = {
  id: "job1", provider: "chesscom", username: "Alice", status: "running",
  processed: 4, total: 15, progress: 27
};
const dimensions = ["opening", "middlegame", "endgame", "tactics", "defense", "conversion"]
  .map((key, index) => ({ key, label: key, score: [92, 82, null, 0, 62, 70][index] }));
const report = { dimensions, firstGameAt: "2026-03-04T12:00Z", lastGameAt: "2026-04-04T12:00Z" };

function loadPage(api, store = new Map()) {
  let page, timer;
  const drawRadar = vi.fn();
  const ctx = { scale: vi.fn() };
  const query = {
    select: () => query, fields: () => query,
    exec: (cb) => cb([{ node: { getContext: () => ctx }, width: 300, height: 250 }])
  };
  const wx = {
    createSelectorQuery: () => query, getWindowInfo: () => ({ pixelRatio: 2 }),
    getStorageSync: (key) => store.get(key), setStorageSync: (key, value) => store.set(key, value)
  };
  runInNewContext(source("index"), {
    wx, require: () => ({ api, drawRadar }),
    setTimeout: (callback) => { timer = callback; return callback; },
    clearTimeout: (id) => { if (id === timer) timer = undefined; },
    Page(config) {
      page = { ...config, setData(data, done) { Object.assign(this.data, data); done?.(); } };
    }
  });
  return { page, drawRadar, tick() { const callback = timer; timer = undefined; return callback?.(); } };
}

describe("mini program strength analysis", () => {
  it("keeps a name per platform and preserves edits when connected profiles arrive late", async () => {
    const api = vi.fn().mockResolvedValueOnce({ username: "Linked", chessCom: { username: "Alice" } });
    const { page } = loadPage(api);
    const loading = page.onLoad();
    page.input({ detail: { value: "my_player" } });
    await loading;
    expect(page.data.username).toBe("my_player");
    const choose = (provider) => page.select({ currentTarget: { dataset: { provider } } });
    choose("chesscom");
    expect(page.data.username).toBe("Alice");
    page.input({ detail: { value: "bad name" } });
    await page.start();
    expect(page.data.error).toContain("用户名");
    expect(api).toHaveBeenCalledOnce();
    choose("lichess");
    expect(page.data).toMatchObject({ provider: "lichess", username: "my_player", error: "" });
  });

  it("starts once, pauses while hidden and restores a pending job when the page reopens", async () => {
    const store = new Map();
    const api = vi.fn()
      .mockResolvedValueOnce({ chessCom: { username: "Alice" } })
      .mockResolvedValueOnce({ ...job, status: "queued", total: 0 })
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({ username: "Other" })
      .mockResolvedValueOnce({ ...job, status: "succeeded", result: report });
    const first = loadPage(api, store);
    await first.page.onLoad();
    first.page.onShow();
    await Promise.all([first.page.start(), first.page.start()]);
    expect(api).toHaveBeenLastCalledWith(endpoint, { provider: "chesscom", username: "Alice" });
    expect(first.page.data).toMatchObject({ busy: true, queued: true });
    first.page.onHide();
    await first.tick();
    expect(api).toHaveBeenCalledTimes(2);
    first.page.onShow();
    await first.tick();
    expect(first.page.data).toMatchObject({ progress: 27, processed: 4, total: 15 });
    first.page.onUnload();
    const second = loadPage(api, store);
    await second.page.onLoad();
    second.page.onShow();
    await second.tick();
    expect(api).toHaveBeenLastCalledWith(endpoint + "/job1");
    expect(second.page.data).toMatchObject({
      busy: false, provider: "chesscom", username: "Alice", partial: true, expanded: "tactics", report
    });
    expect(second.drawRadar).toHaveBeenCalledWith(expect.anything(), dimensions);
    expect(second.page.jobId).toBe("");
    second.page.select({ currentTarget: { dataset: { provider: "lichess" } } });
    expect(second.page.data).toMatchObject({ username: "Other", report: null });
  });

  it("retries a transient failure without submitting twice, drops expired jobs and shows provider errors", async () => {
    const api = vi.fn()
      .mockResolvedValueOnce({ chessCom: { username: "Alice" } })
      .mockResolvedValueOnce(job)
      .mockRejectedValueOnce(new Error("网络错误"))
      .mockRejectedValueOnce(Object.assign(new Error(), { status: 404 }))
      .mockResolvedValueOnce({ ...job, status: "failed", error: { message: "没有已结束的对局" } });
    const { page, tick } = loadPage(api);
    await page.onLoad();
    page.onShow();
    await page.start();
    await tick();
    expect(page.data).toMatchObject({ resume: true, busy: false, error: "网络错误" });
    await page.start();
    expect(api).toHaveBeenLastCalledWith(endpoint + "/job1");
    expect(page.data.resume).toBe(false);
    expect(page.data.error).toContain("已失效");
    await page.start();
    expect(api).toHaveBeenLastCalledWith(endpoint, { provider: "chesscom", username: "Alice" });
    expect(page.data).toMatchObject({ error: "没有已结束的对局", busy: false, report: null });
  });

  it("draws six axes, preserving zero scores and gaps for insufficient samples", () => {
    const module = {};
    runInNewContext(source("radar"), { module });
    const ctx = {
      moveTo: vi.fn(), lineTo: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(),
      fill: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fillText: vi.fn()
    };
    module.exports.drawRadar(ctx, dimensions);
    expect(ctx.fillText.mock.calls.map(([text]) => text)).toContain("—");
    expect(ctx.arc).toHaveBeenCalledTimes(5);
    expect(ctx.arc.mock.calls.some(([x, y]) => x === 300 && y === 250)).toBe(true);
    expect(ctx.closePath).toHaveBeenCalledTimes(4); // Grid only.
    ctx.closePath.mockClear();
    module.exports.drawRadar(ctx, dimensions.map((item) => ({ ...item, score: item.score ?? 50 })));
    expect(ctx.closePath).toHaveBeenCalledTimes(5); // Grid plus the score polygon.
  });
});
