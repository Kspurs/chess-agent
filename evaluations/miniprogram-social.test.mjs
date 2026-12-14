import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import { expect, it, vi } from "vitest";

const tap = (dataset) => ({ currentTarget: { dataset } });
const input = (value) => ({ detail: { value } });
function screen(name) {
  let page;
  const api = vi.fn(), browse = vi.fn();
  const wx = { showToast: vi.fn(), showModal: vi.fn(), pageScrollTo: vi.fn() };
  function install(definition) {
    page = { ...(definition.methods || definition), data: definition.data,
      setData(update) { Object.assign(this.data, update); } };
  }
  runInNewContext(readFileSync(new URL("../apps/miniprogram/" + name + "/index.js", import.meta.url), "utf8"), {
    Page: install, Component: install, wx, require: () => ({ api, browse })
  });
  return { page, api, browse, wx };
}

const path = "/v1/community/posts";
const post = { id: "p", author: "棋友 1", createdAt: "2026-01-01T12:00:00Z", comments: [], saved: false };
const feed = { items: [post], topics: ["对局复盘", "开局研究"], more: false };

it("browses anonymously, selects a topic, posts and replies to the selected parent", async () => {
  const { page, api, browse } = screen("components/community");
  browse.mockResolvedValue(feed);
  await page.refresh();
  expect(api).not.toHaveBeenCalled();
  expect(page.data.items[0].date).toBe("01-01 20:00");
  await page.select(tap({ field: "section", value: 2 }));
  expect(browse).toHaveBeenLastCalledWith(expect.stringContaining(encodeURIComponent("开局研究")));
  page.compose();
  const draft = { title: "开局选择", text: "d4 还是 e4？" };
  api.mockResolvedValueOnce(post);
  await page.publish(input(draft));
  expect(api).toHaveBeenCalledWith(path, { ...draft, topic: "开局研究" });
  const comment = { ...post, id: "c", depth: 0 };
  browse.mockResolvedValueOnce({ ...post, comments: [comment] });
  await page.open(tap({ id: "p", refresh: true }));
  page.reply(tap({ id: "c" }));
  page.type({ ...tap({ field: "comment" }), ...input("同意") });
  api.mockResolvedValueOnce({ ...post, comments: [comment, { ...comment, id: "r", depth: 1 }] });
  await page.submitComment();
  expect(api).toHaveBeenLastCalledWith(path + "/p", { action: "comment", text: "同意", parentId: "c" });
  expect(page.data.thread.comments[1].indent).toBeGreaterThan(0);
  expect(page.data.parent).toBeNull();
  expect(page.data.comment).toBe("");
});

it("uses a private feed for saves and removes unsaved posts", async () => {
  const { page, api } = screen("components/community");
  api.mockResolvedValueOnce({ ...post, saved: true }).mockResolvedValueOnce(feed).mockResolvedValueOnce(post);
  await page.interact(tap({ action: "save", id: "p", value: true }));
  expect(api).toHaveBeenCalledWith(path + "/p", { action: "save", saved: true });
  await page.select(tap({ field: "tab", value: 3 }));
  expect(api).toHaveBeenLastCalledWith(expect.stringContaining("scope=saved"));
  await page.interact(tap({ action: "save", id: "p", value: "false" }));
  expect(api).toHaveBeenLastCalledWith(path + "/p", { action: "save", saved: false });
  expect(page.data.items).toEqual([]);
});

it("publishes a tournament, filters by city and requires confirmation to approve a registration", async () => {
  const { page, api, browse, wx } = screen("pages/meetups");
  browse.mockResolvedValue({ items: [] });
  await page.onShow();
  expect(api).not.toHaveBeenCalled();
  page.toggleForm();
  page.selectKind(tap({ kind: "tournament" }));
  page.pick({ ...tap({ field: "date" }), ...input("2027-01-01") });
  const fields = { city: "上海", capacity: "8", rounds: "3" };
  const meetup = { id: "m", ...fields, role: "host", startsAt: "2027-01-01T14:00", status: "open" };
  api.mockResolvedValue(meetup);
  await page.publish(input(fields));
  expect(api).toHaveBeenCalledWith("/v1/meetups", { city: "上海", capacity: 8, rounds: 3,
    format: "swiss", kind: "tournament", startsAt: meetup.startsAt });
  expect(page.data.filter).toBe(3);
  page.search(input("北京"));
  expect(page.data.items).toEqual([]);
  page.search(input("上海"));
  expect(page.data.items[0].badge).toBe("我发起的");
  page.manage(tap({ id: "m", action: "approve", ticket: "t" }));
  expect(api).toHaveBeenCalledTimes(1);
  wx.showModal.mock.calls[0][0].success({ confirm: true });
  expect(api).toHaveBeenLastCalledWith("/v1/meetups/m", { action: "approve", ticket: "t" });
});
