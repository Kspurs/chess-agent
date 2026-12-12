const { api } = require("../../lib/api");
const { START_FEN } = require("../../lib/chess");

const classifications = { blunder: "严重失误", mistake: "失误", inaccuracy: "不准确" };

function positionSummary(position) {
  const score = position?.score;
  if (!score) return "";
  if (score.type === "mate" && score.value === 0) {
    return position.perspective === "white" ? "白方被将死，黑胜" : "黑方被将死，白胜";
  }
  const side = position.perspective === "white" ? "白方评分 " : "黑方评分 ";
  return side + (score.type === "mate" ? `M${score.value}` : (score.value / 100).toFixed(2));
}

Page({
  data: { game: null, fen: START_FEN, lastMove: "", orientation: "white", ply: 0, count: 0, progress: 0,
    jobStatus: "", error: "", busy: false, moments: [], selectedMoment: null, variationStep: 0, evaluation: "" },

  onLoad(options) { this.gameId = options.id; },

  onShow() {
    this.visible = true;
    if (!this.game) void this.open();
    else this.schedule(0);
  },

  onHide() { this.visible = false; clearTimeout(this.pollTimer); },
  onUnload() { this.onHide(); },

  async open() {
    if (!this.gameId) { this.setData({ error: "缺少对局编号" }); return; }
    try {
      const game = await api(`/v1/games/${encodeURIComponent(this.gameId)}/session`, {});
      this.game = game;
      this.setData({ game: game.id, orientation: game.orientation, count: game.moves.length, error: "" });
      this.seek(game.moves.length);
      try { this.jobId = wx.getStorageSync(this.jobKey()); }
      catch { this.jobId = ""; }
      if (this.jobId) this.schedule(0);
    } catch (error) { this.setData({ error: error.message }); }
  },

  jobKey() { return "chess-review-job-" + this.gameId; },

  async start() {
    if (this.data.busy || !this.game) return;
    this.setData({ busy: true, error: "" });
    clearTimeout(this.pollTimer);
    try {
      const { jobId } = await api("/v1/reviews", { gameId: this.gameId });
      this.jobId = jobId;
      this.artifact = undefined;
      this.lines = [];
      wx.setStorage({ key: this.jobKey(), data: jobId });
      this.setData({ jobStatus: "queued", progress: 0, moments: [], selectedMoment: null, variationStep: 0 });
      this.seek(this.data.ply);
      this.schedule(0);
    } catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },

  schedule(delay = 1200) {
    clearTimeout(this.pollTimer);
    if (this.visible && this.jobId && !["succeeded", "failed", "cancelled"].includes(this.data.jobStatus)) {
      this.pollTimer = setTimeout(() => this.poll(), delay);
    }
  },

  async poll() {
    if (!this.visible || this.polling || !this.jobId) return;
    this.polling = true;
    const jobId = this.jobId;
    let delay = 1200;
    try {
      const job = await api(`/v1/reviews/${encodeURIComponent(jobId)}?variations=true`);
      if (this.jobId !== jobId) return;
      this.setData({ jobStatus: job.status, progress: job.progress,
        error: job.error?.message || "" });
      if (job.result) {
        this.artifact = job.result;
        this.lines = job.lines || [];
        this.setData({ moments: job.result.criticalMoments.map((moment) => ({
          ...moment, label: classifications[moment.classification], turn: Math.ceil(moment.ply / 2)
        })) });
        this.seek(this.data.ply);
      }
    } catch (error) {
      if (error.status === 403 || error.status === 404) {
        this.jobId = "";
        wx.setStorage({ key: this.jobKey(), data: "" });
        this.setData({ jobStatus: "", error: "上次复盘已不可用，可以重新分析。" });
      } else {
        this.setData({ error: error.message });
      }
      delay = 4000;
    } finally {
      this.polling = false;
      this.schedule(delay);
    }
  },

  jump(event) { this.seek(this.data.ply + Number(event.currentTarget.dataset.delta)); },

  seek(ply) {
    if (!this.game || ply < 0 || ply > this.game.moves.length) return;
    const move = this.game.moves[ply - 1];
    const position = this.artifact?.positions?.find((item) => item.ply === ply);
    const evaluation = positionSummary(position);
    this.setData({
      ply, fen: position?.fen || move?.fenAfter || START_FEN, lastMove: move?.uci || "", evaluation,
      selectedMoment: null, variationStep: 0, variationCount: 0, variationLabel: ""
    });
  },

  chooseMoment(event) {
    const ply = Number(event.currentTarget.dataset.ply);
    const moment = this.data.moments.find((item) => item.ply === ply);
    if (!moment) return;
    this.seek(ply - 1);
    this.setData({ selectedMoment: moment, fen: moment.fenBefore,
      variationCount: this.lines.find((line) => line.ply === ply)?.positions.length || 0 });
  },

  stepVariation(event) {
    const moment = this.data.selectedMoment;
    if (!moment) return;
    const step = this.data.variationStep + Number(event.currentTarget.dataset.delta);
    const positions = this.lines.find((line) => line.ply === moment.ply)?.positions || [];
    if (step < 0 || step > positions.length) return;
    const position = positions[step - 1];
    this.setData({ variationStep: step, fen: position?.fen || moment.fenBefore,
      lastMove: position?.uci || "", variationLabel: position?.san || "" });
  },

  ask() {
    if (!this.artifact || !this.jobId) return;
    const position = this.artifact.positions?.find((item) => item.ply === this.data.ply);
    const ply = position ? `&ply=${position.ply}` : "";
    const step = position && this.data.variationStep ? `&variationStep=${this.data.variationStep}` : "";
    wx.navigateTo({ url: `/pages/coach/index?job=${encodeURIComponent(this.jobId)}${ply}${step}` });
  }
});
