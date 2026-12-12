const { api, copy } = require("../../lib/api");
const { START_FEN, isLive, gameStatus } = require("../../lib/chess");

function time(ms, elapsed = 0) {
  const seconds = Math.max(0, Math.ceil((ms - elapsed) / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

Page({
  data: { game: null, fen: START_FEN, legalMoves: [], lastMove: "", orientation: "white", finished: false,
    whiteTime: "", blackTime: "", offerFromOpponent: false, busy: false, error: "", syncError: "" },

  onLoad(options) {
    this.gameId = options.id;
    this.cursor = 0;
  },

  onShow() {
    this.visible = true;
    this.heartbeat = setInterval(() => this.updateClock(), 250);
    if (this.current) this.schedule();
    else void this.open();
  },

  onHide() {
    this.visible = false;
    clearTimeout(this.timer);
    clearInterval(this.heartbeat);
  },

  onUnload() { this.onHide(); },

  async open() {
    if (!this.gameId) { this.setData({ error: "缺少对局编号" }); return; }
    try {
      const game = await api(this.path("/session"), {});
      this.cursor = 0;
      this.update(game);
      this.setData({ error: "", syncError: "" });
      this.schedule();
    } catch (error) { this.setData({ error: error.message }); }
  },

  path(suffix) { return "/v1/games/" + encodeURIComponent(this.gameId) + suffix; },

  update(game) {
    if (this.current?.clock !== game.clock) this.clockAt = Date.now();
    this.current = game;
    const lastMove = game.moves[game.moves.length - 1]?.uci || "";
    const { fen, orientation, status } = game;
    const side = fen.split(" ")[1] === "w" ? "white" : "black";
    const moves = game.variant === "standard" && status === "started" && side === orientation ? game.legalMoves || [] : [];
    this.setData({
      game: { id: game.id, status, variant: game.variant, revision: game.revision, mode: game.mode,
        count: game.moves.length, result: game.result, label: gameStatus(status) },
      fen, orientation, lastMove, legalMoves: moves, finished: !isLive(status),
      offerFromOpponent: Boolean(game.drawOffer && game.drawOffer !== orientation)
    });
    this.updateClock();
  },

  updateClock() {
    const clock = this.current?.clock;
    if (!clock) return;
    const elapsed = this.current.status === "started" ? Date.now() - this.clockAt : 0;
    const whiteTime = time(clock.whiteMs, clock.running === "white" ? elapsed : 0);
    const blackTime = time(clock.blackMs, clock.running === "black" ? elapsed : 0);
    if (whiteTime !== this.data.whiteTime || blackTime !== this.data.blackTime) this.setData({ whiteTime, blackTime });
  },

  schedule(delay = 1200) {
    clearTimeout(this.timer);
    if (this.visible && this.current?.sessionId && isLive(this.current.status)) {
      this.timer = setTimeout(() => this.sync(), delay);
    }
  },

  async sync() {
    if (!this.visible || !this.current?.sessionId || this.syncing) return;
    this.syncing = true;
    const session = this.current.sessionId;
    let delay = 1200;
    try {
      const { events } = await api(`/v1/sessions/${encodeURIComponent(session)}/events/snapshot?after=${this.cursor}`);
      if (this.current?.sessionId !== session || !isLive(this.current.status)) return;
      const next = { ...this.current };
      let changed = false;
      for (const event of events) {
        this.cursor = Math.max(this.cursor, event.sequence);
        const value = event.payload;
        if (value.gameId !== this.gameId) continue;
        if (event.type === "board.position_changed" && (value.moves?.length ?? next.revision) >= next.revision) {
          next.fen = value.fen;
          next.status = value.status || next.status;
          next.moves = value.moves || next.moves;
          next.revision = next.moves.length;
          next.legalMoves = value.legalMoves || [];
          next.drawOffer = value.drawOffer;
          changed = true;
        } else if (event.type === "game.clock_changed") {
          next.clock = { whiteMs: value.whiteMs, blackMs: value.blackMs, running: value.running };
          changed = true;
        } else if (event.type === "game.completed") {
          if (isLive(next.status)) next.status = "finished";
          next.result = value.result;
          changed = true;
        }
      }
      if (changed) this.update(next);
      if (this.data.syncError) this.setData({ syncError: "" });
    } catch (error) {
      if (error.status === 404 && this.visible) await this.open();
      else this.setData({ syncError: "连接中断，正在重试…" });
      delay = 3000;
    } finally {
      this.syncing = false;
      this.schedule(delay);
    }
  },

  async run(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: "" });
    try { await action(); }
    catch (error) {
      this.setData({ error: error.status === 409 ? "棋局已更新，请重新操作。" : error.message });
      if (error.status === 409) this.schedule(0);
    } finally { this.setData({ busy: false }); }
  },

  async change(suffix, payload) {
    const updated = await api(this.path(suffix), { revision: this.current.revision, fen: this.current.fen, ...payload });
    if (updated.revision < this.current.revision || (!isLive(this.current.status) && isLive(updated.status))) return;
    this.update({ ...this.current, ...updated });
    this.schedule(0);
  },

  move(event) {
    if (this.data.legalMoves.includes(event.detail.move)) return this.run(() => this.change("/moves", { move: event.detail.move }));
  },

  action(event) {
    const { action } = event.currentTarget.dataset;
    const title = { resign: "确认认输？", abort: "取消这局对弈？", cancel: "撤销挑战？" }[action];
    const execute = () => this.run(() => this.change("/actions", { action }));
    if (title) wx.showModal({ title, success: ({ confirm }) => { if (confirm) void execute(); } });
    else void execute();
  },

  openReview() { wx.navigateTo({ url: "/pages/review/index?id=" + encodeURIComponent(this.gameId) }); },

  rematch() {
    return this.run(async () => {
      await api(this.path("/rematch"), {});
      wx.showToast({ title: "已发送再战挑战", icon: "none" });
    });
  },

  copyPgn() { return this.run(async () => copy((await api(this.path("/pgn"))).pgn, "已复制 PGN 棋谱")); }
});
