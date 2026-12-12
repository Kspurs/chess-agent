const { START_FEN, boardFromFen } = require("../../lib/chess");

Component({
  properties: {
    fen: { type: String, value: START_FEN },
    orientation: { type: String, value: "white" },
    legalMoves: { type: Array, value: [] },
    lastMove: { type: String, value: "" }
  },

  data: { squares: [], selected: "", promotions: [] },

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
    attached() { this.renderBoard(""); }
  },

  methods: {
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
