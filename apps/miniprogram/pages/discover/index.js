const catalog = require("./catalog");
const platforms = ["全部", ...new Set(catalog.map((video) => video.platform))];

function matches(video, platform, keyword) {
  return (platform === "全部" || video.platform === platform) &&
    [video.title, video.author, video.topic, video.note].some((field) => field.toLowerCase().includes(keyword));
}

Page({
  data: { section: "community", platforms, platform: "全部", query: "", videos: catalog },

  selectSection(event) { this.setData({ section: event.currentTarget.dataset.section }); },

  filter(platform, query) {
    const keyword = query.trim().toLowerCase();
    this.setData({ platform, query, videos: catalog.filter((video) => matches(video, platform, keyword)) });
  },

  selectPlatform(event) {
    this.filter(event.currentTarget.dataset.platform, this.data.query);
  },

  search(event) {
    this.filter(this.data.platform, event.detail.value);
  },

  resetFilters() {
    this.filter("全部", "");
  },

  copyLink(event) {
    const video = catalog.find((item) => item.id === event.currentTarget.dataset.id);
    if (!video) return;
    wx.setClipboardData({
      data: video.url,
      success: () => wx.showToast({ title: "链接已复制，请在浏览器打开", icon: "none" }),
      fail: () => wx.showToast({ title: "复制失败，请重试", icon: "none" })
    });
  },

  openBilibili(event) {
    const video = catalog.find((item) => item.id === event.currentTarget.dataset.id);
    const match = video && video.url.match(/^https:\/\/www\.bilibili\.com\/video\/(BV[A-Za-z0-9]+)\/$/);
    if (!match) return;
    wx.navigateToMiniProgram({
      appId: "wx7564fd5313d24844",
      path: "pages/video/video?bvid=" + match[1],
      fail: (error) => {
        if (!/cancel/i.test(error.errMsg || "")) {
          wx.showToast({ title: "未能打开，请点「复制链接」", icon: "none" });
        }
      }
    });
  }
});
