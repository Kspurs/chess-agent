const { api, copy } = require("../../lib/api");

const attemptKey = "chess-lichess-oauth-attempt";

Page({
  data: { connected: false, username: "", attempt: null, candidate: "", busy: false, error: "", status: "" },

  onShow() {
    try { this.setData({ attempt: wx.getStorageSync(attemptKey) || null }); }
    catch { this.setData({ attempt: null }); }
    this.refresh();
  },

  async run(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: "" });
    try { await action(); }
    catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },

  refresh() {
    return this.run(async () => {
      const result = await api("/v1/connection");
      this.setData({ connected: result.lichessConnected, username: result.username || "" });
      if (!this.data.attempt) return;
      const pending = await api("/v1/miniprogram/lichess/status", { attemptId: this.data.attempt.attemptId });
      const status = { waiting: "等待在浏览器完成授权", exchanging: "正在读取 Lichess 账号", ready: "已取得授权，请确认账号",
        failed: "授权未完成，请重新生成链接", expired: "授权链接已失效，请重新生成" }[pending.status];
      this.setData({ status, candidate: pending.username || "" });
      if (pending.status === "failed" || pending.status === "expired") this.saveAttempt(null);
    });
  },

  start() {
    return this.run(async () => {
      const result = await api("/v1/miniprogram/lichess/start", {});
      this.saveAttempt(result);
      this.setData({ candidate: "", status: "已生成授权链接，请复制到浏览器打开" });
      copy(result.authorizationUrl, "已复制授权链接");
    });
  },

  copyLink() {
    if (this.data.attempt) copy(this.data.attempt.authorizationUrl, "已复制授权链接");
  },

  confirm() {
    return this.run(async () => {
      const { attempt, candidate } = this.data;
      if (!attempt || !candidate) return;
      await api("/v1/miniprogram/lichess/confirm", { attemptId: attempt.attemptId, username: candidate });
      this.saveAttempt(null);
      this.setData({ connected: true, username: candidate, candidate: "", status: "已绑定 Lichess" });
    });
  },

  disconnect() {
    wx.showModal({
      title: "解除 Lichess 绑定？",
      content: "解除后可以重新授权绑定账号。",
      success: ({ confirm }) => {
        if (!confirm) return;
        void this.run(async () => {
          const { revoked } = await api("/v1/accounts/lichess/disconnect", {});
          this.saveAttempt(null);
          this.setData({
            connected: false, username: "", candidate: "",
            status: revoked ? "已解除绑定" : "已解除绑定。可在 Lichess 设置中撤销授权。"
          });
        });
      }
    });
  },

  saveAttempt(attempt) {
    this.setData({ attempt });
    wx.setStorage({ key: attemptKey, data: attempt });
  }
});
