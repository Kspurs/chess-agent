const { api, copy } = require("../../lib/api");
const { drawRadar } = require("./radar");

const endpoint = "/v1/analysis/strength";
const pendingKey = "chess-strength-pending";

function dateLabel(timestamp) {
  const date = new Date(timestamp);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join(".");
}

Page({
  data: {
    provider: "lichess", username: "", busy: false, resume: false, error: "",
    progress: 0, total: 0, processed: 0, queued: false, report: null, expanded: ""
  },

  async onLoad() {
    this.names = {};
    try { this.jobId = wx.getStorageSync(pendingKey); }
    catch { this.jobId = ""; }
    if (this.jobId) this.setData({ busy: true });
    try {
      const connection = await api("/v1/connection");
      if (this.unloaded) return;
      if (this.names.lichess === undefined) this.names.lichess = connection.username || "";
      if (this.names.chesscom === undefined) this.names.chesscom = connection.chessCom?.username || "";
      const preferChessCom = !this.selected && !this.names.lichess && this.names.chesscom;
      const provider = preferChessCom ? "chesscom" : this.data.provider;
      this.setData({ provider, username: this.names[provider] });
    } catch { /* The username can still be entered manually. */ }
  },

  onShow() {
    this.visible = true;
    if (this.data.busy) this.schedule(0);
    if (this.data.report) this.renderRadar();
  },

  onHide() { this.visible = false; clearTimeout(this.timer); },
  onUnload() { this.onHide(); this.unloaded = true; },

  select(event) {
    const provider = event.currentTarget.dataset.provider;
    if (provider !== this.data.provider) this.edit(provider, this.names[provider] || "");
  },

  input(event) { this.edit(this.data.provider, event.detail.value); },

  edit(provider, username) {
    if (this.data.busy) return;
    this.selected = true;
    this.names[provider] = username;
    if (this.jobId) this.savePending("");
    this.setData({ provider, username, report: null, resume: false, error: "" });
  },

  savePending(id) {
    this.jobId = id;
    try { wx.setStorageSync(pendingKey, id); }
    catch { /* Polling also works without storage. */ }
  },

  async start() {
    if (this.data.busy) return;
    if (this.jobId) {
      this.setData({ busy: true, resume: false, error: "" });
      return this.poll();
    }
    const { provider } = this.data;
    const username = this.data.username.trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(username)) {
      this.setData({ error: "请输入平台用户名，只可包含英文字母、数字、下划线或短横线。" });
      return;
    }
    this.setData({ busy: true, username, error: "", report: null, progress: 0, processed: 0, total: 0, queued: false });
    try {
      const job = await api(endpoint, { provider, username });
      if (!this.unloaded) this.updateJob(job);
      else if (job.status === "queued" || job.status === "running") this.savePending(job.id);
    } catch (error) {
      if (!this.unloaded) this.setData({ busy: false, error: error.status === 403 ? "请在 Lichess 对局结束后再分析。" : error.message });
    }
  },

  schedule(delay = 1500) {
    clearTimeout(this.timer);
    if (this.visible && this.jobId) this.timer = setTimeout(() => this.poll(), delay);
  },

  async poll() {
    if (!this.visible || this.polling || !this.jobId) return;
    this.polling = true;
    try {
      const job = await api(endpoint + "/" + encodeURIComponent(this.jobId));
      if (!this.unloaded) this.updateJob(job);
    } catch (error) {
      if (this.unloaded) return;
      const expired = error.status === 404;
      if (expired) this.savePending("");
      const message = error.status === 403 ? "请在 Lichess 对局结束后继续查看报告。" : error.message;
      this.setData({ busy: false, resume: !expired, error: expired ? "上次分析已失效，请重新分析。" : message });
    } finally { this.polling = false; }
  },

  updateJob(job) {
    const { provider, username, processed, total, progress, result } = job;
    this.selected = true;
    this.names[provider] = username;
    const busy = job.status === "queued" || job.status === "running";
    if (this.jobId !== (busy ? job.id : "")) this.savePending(busy ? job.id : "");
    const state = { busy, provider, username, processed, total, progress, queued: job.status === "queued" };
    if (busy) {
      this.setData(state);
      this.schedule();
    } else if (job.status === "succeeded" && result) {
      const first = dateLabel(result.firstGameAt), last = dateLabel(result.lastGameAt);
      const rated = result.dimensions.filter((item) => item.score !== null);
      const focus = rated.sort((a, b) => a.score - b.score || b.samples - a.samples)[0];
      this.setData({
        ...state, report: result, period: first === last ? first : first + " – " + last,
        partial: rated.length < result.dimensions.length, focus: focus?.key || "", expanded: focus?.key || ""
      }, () => this.renderRadar());
    } else {
      this.setData({ ...state, error: job.error?.message || "分析未完成，请重试。" });
    }
  },

  renderRadar() {
    if (!this.visible) return;
    wx.createSelectorQuery().select("#radar").fields({ node: true, size: true }).exec(([canvas]) => {
      if (!this.visible || !this.data.report || !canvas?.node || !canvas.width || !canvas.height) return;
      const ratio = wx.getWindowInfo().pixelRatio;
      canvas.node.width = canvas.width * ratio;
      canvas.node.height = canvas.height * ratio;
      const ctx = canvas.node.getContext("2d");
      ctx.scale(canvas.node.width / 600, canvas.node.height / 500);
      drawRadar(ctx, this.data.report.dimensions);
    });
  },

  toggle(event) {
    const { key } = event.currentTarget.dataset;
    this.setData({ expanded: this.data.expanded === key ? "" : key });
  },

  copyGame(event) { copy(event.currentTarget.dataset.url, "已复制对局链接"); }
});
