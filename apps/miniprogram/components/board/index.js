const { START_FEN, boardFromFen } = require("../../lib/chess");
const appearanceKey = "metachess-board-v1";
const palettes = ["经典绿", "胡桃木", "海蓝", "紫藤", "琥珀", "石墨"];
const styles = ["经典", "字母", "徽章"];

Component({
  properties: {
    fen: { type: String, value: START_FEN },
    orientation: { type: String, value: "white" },
    legalMoves: { type: Array, value: [] },
    lastMove: { type: String, value: "" }
  },

  data: { squares: [], selected: "", promotions: [], palettes, styles, palette: 0, shape: 0 },

  observers: {
    "fen, orientation, legalMoves, lastMove": function () {
      const { fen, orientation, legalMoves } = this.data;
      const key = `${fen}|${orientation}|${legalMoves.join(" ")}`;
      if (key !== this.boardKey) {
        this.boardKey = key;
        this.setData({ selected: "", promotions: [] });
      }
      this.renderBoard(this.data.selected);
    }
  },

  lifetimes: {
    attached() { this.restoreStyle(); this.renderBoard(""); }
  },

  pageLifetimes: { show() { this.restoreStyle(); } },

  methods: {
    restoreStyle() {
      try {
        const { palette, shape } = wx.getStorageSync(appearanceKey) || {};
        if (Number.isInteger(palette) && palettes[palette] && Number.isInteger(shape) && styles[shape]) {
          this.setData({ palette, shape });
        }
      } catch { /* Storage may be unavailable. */ }
    },

    changeStyle(event) {
      const field = event.currentTarget.dataset.field;
      const value = Number(event.detail.value);
      this.setData({ [field]: value });
      const { palette, shape } = this.data;
      try { wx.setStorageSync(appearanceKey, { palette, shape }); } catch { /* Keep the current style. */ }
    },

    renderBoard(selected) {
      const { fen, orientation, legalMoves, lastMove } = this.data;
      this.setData({ squares: boardFromFen(fen, orientation, selected, legalMoves, lastMove) });
    },

    select(event) {
      const square = event.currentTarget.dataset.square;
      const { selected, legalMoves } = this.data;
      if (this.data.promotions.length || !legalMoves.length) return;
      const moves = legalMoves.filter((move) => move.slice(0, 4) === selected + square);
      if (moves.length > 1) {
        const labels = { q: "后", r: "车", b: "象", n: "马" };
        this.setData({ promotions: moves.map((move) => ({ move, label: labels[move[4]] })) });
      } else if (moves.length === 1) {
        this.commit(moves[0]);
      } else {
        const next = square !== selected && legalMoves.some((move) => move.startsWith(square)) ? square : "";
        this.setData({ selected: next });
        this.renderBoard(next);
      }
    },

    promote(event) { this.commit(event.currentTarget.dataset.move); },
    cancelPromotion() { this.setData({ promotions: [] }); },

    commit(move) {
      if (!this.data.legalMoves.includes(move)) return;
      this.setData({ selected: "", promotions: [] });
      this.renderBoard("");
      this.triggerEvent("move", { move });
    }
  }
});
