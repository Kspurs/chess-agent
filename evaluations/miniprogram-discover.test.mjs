import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const read = (file) => readFileSync(new URL("../apps/miniprogram/" + file, import.meta.url), "utf8");
const manifest = JSON.parse(read("app.json"));
const catalogModule = { exports: {} };
runInNewContext(read("pages/discover/catalog.js"), { module: catalogModule });
const catalog = catalogModule.exports;
const pageScript = read("pages/discover/index.js");
const tap = (dataset) => ({ currentTarget: { dataset } });

describe("小程序 · 发现", () => {
  let page, wx;
  beforeEach(() => {
    wx = { setClipboardData: vi.fn(), navigateToMiniProgram: vi.fn(), showToast: vi.fn() };
    runInNewContext(pageScript, {
      wx, require: (name) => { expect(name).toBe("./catalog"); return catalog; },
      Page(definition) {
        page = { ...definition, data: { ...definition.data }, setData(update) { Object.assign(this.data, update); } };
      }
    });
  });

  it("registers a discover tab and retains the openings page", () => {
    const tabs = manifest.tabBar.list.map((tab) => tab.pagePath);
    expect(tabs.length).toBeLessThanOrEqual(5);
    expect(tabs).toContain("pages/discover/index");
    expect(manifest.pages).toEqual(expect.arrayContaining([...tabs, "pages/openings/index"]));
  });

  it("shows distinct publisher videos offline, not platform homepages", () => {
    const watchPages = {
      "哔哩哔哩": /^https:\/\/www\.bilibili\.com\/video\/BV[A-Za-z0-9]{10}\/$/,
      "央视网": /^https:\/\/tv\.cctv\.com\/\d{4}\/\d\d\/\d\d\/VIDE\w+\.shtml$/,
      YouTube: /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/
    };
    expect(new Set(page.data.platforms)).toEqual(new Set(["全部", ...Object.keys(watchPages)]));
    expect(new Set(catalog.map((item) => item.id)).size).toBe(catalog.length);
    expect(new Set(catalog.map((item) => item.url)).size).toBe(catalog.length);
    for (const video of page.data.videos) expect(video.url).toMatch(watchPages[video.platform]);
  });

  it("combines search and platform filters and recovers from no results", () => {
    page.selectPlatform(tap({ platform: "YouTube" }));
    page.search({ detail: { value: "  BARTHOLOMEW  " } });
    expect(page.data.videos.length).toBeGreaterThan(0);
    expect(page.data.videos.every((video) => video.platform === "YouTube" && video.author.includes("Bartholomew"))).toBe(true);
    page.selectPlatform(tap({ platform: "央视网" }));
    expect(page.data.videos).toEqual([]);
    page.resetFilters();
    expect(page.data.videos).toEqual(catalog);
  });

  it("uses the selected Bilibili video, handles unavailable jump and leaves a working copy action", () => {
    const video = catalog.find((entry) => entry.platform === "哔哩哔哩");
    page.openBilibili(tap({ id: video.id }));
    const [jump] = wx.navigateToMiniProgram.mock.calls[0];
    expect(jump.path).toBe("pages/video/video?bvid=" + new URL(video.url).pathname.split("/")[2]);
    jump.fail({ errMsg: "navigateToMiniProgram:fail cancel" });
    expect(wx.showToast).not.toHaveBeenCalled();
    jump.fail({ errMsg: "navigateToMiniProgram:fail not available" });
    expect(wx.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining("复制") }));
    for (const entry of catalog) {
      page.copyLink(tap({ id: entry.id }));
      expect(wx.setClipboardData).toHaveBeenLastCalledWith(expect.objectContaining({ data: entry.url }));
    }
  });
});
