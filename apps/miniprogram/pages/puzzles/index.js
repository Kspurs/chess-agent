const { api } = require("../../lib/api");
const { START_FEN } = require("../../lib/chess");

const themes = [
  { name: "全部题型", value: "" }, { name: "一步将死", value: "mateIn1" },
  { name: "双攻", value: "fork" }, { name: "牵制", value: "pin" }, { name: "残局", value: "endgame" }
];

Page({
  data: { themes, themeIndex: 0, puzzle: null, fen: START_FEN, lastMove: "", orientation: "white", legalMoves: [],
    complete: false, correct: false, profile: null, hintText: "", message: "", error: "", busy: false },

  onShow() { this.loadProfile().catch((error) => this.setData({ error: error.message })); },

  async loadProfile() { this.setData({ profile: await api("/v1/puzzles/profile") }); },

  setTheme(event) { this.setData({ themeIndex: Number(event.detail.value) }); },

  async run(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: "" });
    try { await action(); }
    catch (error) { this.setData({ error: error.message }); }
    finally { this.setData({ busy: false }); }
  },

  start() {
    return this.run(async () => {
      const theme = themes[this.data.themeIndex].value;
      const puzzle = await api("/v1/puzzles", { includeLegalMoves: true, ...(theme ? { theme } : {}) });
      this.setData({ puzzle, fen: puzzle.initialFen, legalMoves: puzzle.legalMoves || [], lastMove: "",
        orientation: puzzle.initialFen.split(" ")[1] === "w" ? "white" : "black",
        complete: false, correct: false, hintText: "", message: "" });
    });
  },

  move(event) {
    if (!this.data.puzzle || !this.data.legalMoves.includes(event.detail.move)) return;
    return this.run(async () => {
      const move = event.detail.move;
      const response = await api(this.path("/moves"), { move, includeLegalMoves: true });
      this.setData({ complete: response.complete, correct: response.correct, fen: response.fen,
        legalMoves: response.legalMoves || [], lastMove: response.opponentMove || (response.correct ? move : ""),
        hintText: "", message: response.correct ? (response.complete ? "答对了！" : "正确，继续找下一步。") : "这步错过了题目的战术。" });
      if (response.complete) await this.loadProfile();
    });
  },

  hint(event) {
    return this.run(async () => {
      const { hint } = await api(this.path("/hints"), { level: Number(event.currentTarget.dataset.level) });
      this.setData({ hintText: hint });
    });
  },

  path(suffix) { return `/v1/puzzles/${encodeURIComponent(this.data.puzzle.id)}${suffix}`; }
});
