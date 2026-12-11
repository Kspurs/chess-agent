const { apiBaseUrl } = require("../../config");
const preview = require("./preview");
const cacheKey = "chess-news-feed-v1";

function formatDate(iso) {
  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp)
    ? new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
    : "";
}

Page({
  data: {
    filters: ["全部", "FIDE", "Lichess"],
    filter: "全部",
    featured: null,
    stories: [],
    loading: false,
    status: ""
  },

  onLoad() {
    const cached = wx.getStorageSync(cacheKey);
    this.items = Array.isArray(cached) && cached.length ? cached : preview;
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

  renderFeed() {
    const { filter } = this.data;
    const items = this.items
      .filter((item) => filter === "全部" || item.source === filter)
      .map((item) => ({ ...item, date: formatDate(item.publishedAt) }));
    this.setData({ featured: items[0] || null, stories: items.slice(1) });
  },

  refresh() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    const showFailure = () => {
      const fallback = this.items === preview ? "预览资讯" : "上次加载的资讯";
      this.setData({ status: `更新失败 · 显示${fallback}` });
    };
    wx.request({
      url: `${apiBaseUrl}/v1/news`,
      timeout: 10000,
      success: ({ statusCode, data }) => {
        if (statusCode !== 200 || !data || !Array.isArray(data.items) || !data.items.length) {
          showFailure();
          return;
        }
        const unavailable = Array.isArray(data.unavailableSources) ? data.unavailableSources : [];
        // Keep previously loaded entries for a missing source across API restarts.
        const returnedSources = new Set(data.items.map((item) => item.source));
        const retained = this.items === preview ? [] : this.items.filter((item) =>
          unavailable.includes(item.source) && !returnedSources.has(item.source)
        );
        this.items = [...data.items, ...retained].sort(
          (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)
        );
        wx.setStorage({ key: cacheKey, data: this.items });
        this.setData({ status: unavailable.length ? `${unavailable.join("、")} 暂时无法更新` : "已更新" });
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
      success: () => wx.showToast({ title: "原文链接已复制", icon: "none" })
    });
  }
});
