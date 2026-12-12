const { api } = require("../../lib/api");
const { gameStatus } = require("../../lib/chess");

const clocks = [
  { label: "3+2 快棋", initialSeconds: 180, incrementSeconds: 2 },
  { label: "5+3 快棋", initialSeconds: 300, incrementSeconds: 3 },
  { label: "10+5 快棋", initialSeconds: 600, incrementSeconds: 5 },
  { label: "15+10 慢棋", initialSeconds: 900, incrementSeconds: 10 },
  { label: "通信棋 · 每步 2 天", daysPerTurn: 2 }
];

Page({
  data: {
    connected: false, username: "", mode: "computer", color: "white", level: 3,
    levels: [1, 2, 3, 4, 5, 6, 7, 8], opponent: "", timeIndex: 1, clocks: clocks.slice(0, 4),
    rated: false, games: [], incoming: [], outgoing: [], busy: false, seeking: false, error: "", notice: ""
  },

  onShow() { this.visible = true; this.refresh(); },
  onHide() { this.visible = false; void this.stopMatching(false); },
  onUnload() { this.onHide(); },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()); },

  async run(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: "" });
    try { await action(); }
    catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },

  refresh() { return this.run(() => this.load()); },

  async load() {
    const connection = await api("/v1/connection");
    this.setData({ connected: connection.lichessConnected, username: connection.username || "" });
    if (!connection.lichessConnected) {
      this.setData({ games: [], incoming: [], outgoing: [] });
      return;
    }
    const { items } = await api("/v1/games");
    this.setData({ games: items.map((game) => ({ ...game, label: gameStatus(game.status) })) });
    const challenges = await api("/v1/challenges");
    this.setData(challenges);
  },

  setMode(event) {
    const mode = event.currentTarget.dataset.value;
    const available = mode === "human" ? clocks : mode === "seek" ? clocks.slice(2, 4) : clocks.slice(0, 4);
    this.setData({ mode, clocks: available, timeIndex: mode === "seek" ? 0 : Math.min(this.data.timeIndex, available.length - 1) });
  },

  setColor(event) { this.setData({ color: event.currentTarget.dataset.value }); },
  setLevel(event) { this.setData({ level: Number(event.detail.value) + 1 }); },
  setTime(event) { this.setData({ timeIndex: Number(event.detail.value) }); },
  setOpponent(event) { this.setData({ opponent: event.detail.value }); },
  setRated(event) { this.setData({ rated: event.detail.value }); },

  create() {
    if (this.data.mode === "seek") return this.startMatching();
    return this.run(async () => {
      const { mode, color, level, opponent, rated, timeIndex } = this.data;
      const clock = this.data.clocks[timeIndex];
      if (mode === "human" && !opponent.trim()) throw new Error("请输入对手的 Lichess 用户名");
      const params = {
        mode, color,
        ...(clock.daysPerTurn ? { daysPerTurn: clock.daysPerTurn } : { initialSeconds: clock.initialSeconds, incrementSeconds: clock.incrementSeconds }),
        ...(mode === "human" ? { opponentUsername: opponent.trim(), rated } : { computerLevel: level })
      };
      const form = JSON.stringify(params);
      if (this.operation?.form !== form) this.operation = { form, id: `${Date.now()}-${Math.random().toString(36).slice(2)}` };
      const game = await api("/v1/games", { ...params, operationId: this.operation.id });
      this.operation = null;
      this.navigate(game.id);
    });
  },

  startMatching() {
    if (this.data.seeking) return;
    return this.run(async () => {
      const selected = this.data.clocks[this.data.timeIndex];
      const seek = await api("/v1/seeks", {
        minutes: selected.initialSeconds / 60, increment: selected.incrementSeconds, rated: this.data.rated
      });
      this.seek = seek.id;
      if (!this.visible) { await this.stopMatching(false); return; }
      this.setData({ seeking: true, notice: "正在 Lichess 匹配对手…" });
      this.scheduleMatch();
    });
  },

  scheduleMatch() {
    clearTimeout(this.matchTimer);
    if (this.seek && this.visible) this.matchTimer = setTimeout(() => this.pollMatch(), 1200);
  },

  async pollMatch() {
    const seek = this.seek;
    if (!seek || !this.visible) return;
    try {
      const result = await api(`/v1/seeks/${encodeURIComponent(seek)}`);
      if (this.seek !== seek) return;
      if (result.status === "waiting") { this.scheduleMatch(); return; }
      this.seek = null;
      this.setData({ seeking: false, notice: result.status === "matched" ? "已匹配对手。" : "匹配已结束，请重试。" });
      if (result.status === "matched") this.navigate(result.gameId);
    } catch {
      if (this.seek !== seek) return;
      await this.stopMatching(false);
      this.setData({ notice: "匹配连接已断开，请重试。" });
    }
  },

  cancelMatching() { return this.stopMatching(true); },

  async stopMatching(showResult) {
    clearTimeout(this.matchTimer);
    const seek = this.seek;
    this.seek = null;
    if (!seek) return;
    this.setData({ seeking: false, notice: showResult ? "已取消匹配。" : "" });
    try {
      const result = await api(`/v1/seeks/${encodeURIComponent(seek)}/cancel`, {});
      if (showResult && result.status === "matched") this.navigate(result.gameId);
    } catch {
      if (showResult) this.setData({ notice: "连接中断，Lichess 匹配将自动结束。" });
    }
  },

  open(event) { this.navigate(event.currentTarget.dataset.id); },

  navigate(id) { wx.navigateTo({ url: "/pages/game/index?id=" + encodeURIComponent(id) }); },

  respond(event) {
    const { id, response } = event.currentTarget.dataset;
    return this.run(async () => {
      await api(`/v1/challenges/${encodeURIComponent(id)}/respond`, { accept: response === "accept" });
      if (response === "accept") this.navigate(id);
      else {
        this.setData({ notice: "已拒绝挑战。" });
        await this.load();
      }
    });
  },

  cancel(event) {
    const id = event.currentTarget.dataset.id;
    return this.run(async () => {
      await api(`/v1/challenges/${encodeURIComponent(id)}/cancel`, {});
      this.setData({ notice: "已撤销挑战。" });
      await this.load();
    });
  }
});
