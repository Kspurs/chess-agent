const { apiBaseUrl } = require("../../config");
const preview = require("./preview");
const cacheKey = "chess-news-feed-v1";
const sources = ["FIDE", "Lichess"];

function normalizeFeed(items) {
  const entries = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !sources.includes(item.source) ||
        typeof item.title !== "string" || !item.title.trim() ||
        typeof item.url !== "string" || !/^https:\/\/\S+$/i.test(item.url) ||
        typeof item.publishedAt !== "string" || !Number.isFinite(Date.parse(item.publishedAt))) {
      continue;
    }
    entries.set(item.url, item);
  }
  return [...entries.values()].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

function formatDate(iso) {
  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp)
    ? new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
    : "";
}

Page({
  data: {
    filters: ["全部", ...sources],
    filter: "全部",
    query: "",
    featured: null,
    stories: [],
    loading: false,
    refreshFailed: false,
    status: ""
  },

  onLoad() {
    let cached = [];
    try {
      cached = normalizeFeed(wx.getStorageSync(cacheKey));
    } catch {
      // Storage may be unavailable. The bundled feed still works offline.
    }
    this.items = cached.length ? cached : preview;
    this.setData({ status: this.items === preview ? "预览资讯" : "上次加载的资讯" });
    this.renderFeed();
    this.refresh();
  },

  onPullDownRefresh() {
    this.refresh();
  },

  selectFilter(event) {
    this.setData({ filter: event.currentTarget.dataset.source });
    this.renderFeed();
  },

  search(event) {
    this.setData({ query: event.detail.value });
    this.renderFeed();
  },

  clearSearch() {
    this.setData({ query: "" });
    this.renderFeed();
  },

  renderFeed() {
    const { filter, query } = this.data;
    const keyword = query.trim().toLowerCase();
    const items = this.items
      .filter((item) => filter === "全部" || item.source === filter)
      .filter((item) => item.title.toLowerCase().includes(keyword))
      .map((item) => ({ ...item, date: formatDate(item.publishedAt) }));
    this.setData({ featured: items[0] || null, stories: items.slice(1) });
  },

  refresh() {
    if (this.data.loading) return;
    this.setData({ loading: true, refreshFailed: false });
    const showFailure = () => {
      const fallback = this.items === preview ? "预览资讯" : "上次加载的资讯";
      this.setData({ status: `更新失败 · 显示${fallback}`, refreshFailed: true });
    };
    wx.request({
      url: `${apiBaseUrl}/v1/news`,
      timeout: 10000,
      success: ({ statusCode, data }) => {
        const incoming = statusCode === 200 && data ? normalizeFeed(data.items) : [];
        if (!incoming.length) {
          showFailure();
          return;
        }
        const unavailable = Array.isArray(data.unavailableSources)
          ? sources.filter((source) => data.unavailableSources.includes(source))
          : [];
        const retained = this.items === preview ? [] : this.items.filter((item) =>
          unavailable.includes(item.source)
        );
        this.items = normalizeFeed([...retained, ...incoming]);
        wx.setStorage({ key: cacheKey, data: this.items });
        this.setData({
          status: unavailable.length ? `${unavailable.join("、")} 暂时无法更新` : "已更新",
          refreshFailed: unavailable.length > 0
        });
        this.renderFeed();
      },
      fail: showFailure,
      complete: () => {
        this.setData({ loading: false });
        wx.stopPullDownRefresh();
      }
    });
  },

  copyArticle(event) {
    wx.setClipboardData({
      data: event.currentTarget.dataset.url,
      success: () => wx.showToast({ title: "原文链接已复制", icon: "none" }),
      fail: () => wx.showToast({ title: "复制失败，请重试", icon: "none" })
    });
  }
});
