const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const pieces = {
  K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙",
  k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟"
};

function boardFromFen(fen, orientation, selected, legalMoves, lastMove) {
  const targets = new Set(legalMoves.filter((move) => selected && move.startsWith(selected)).map((move) => move.slice(2, 4)));
  const squares = fen.split(" ")[0].split("/").flatMap((rank) =>
    [...rank].flatMap((symbol) => /^[1-8]$/.test(symbol) ? Array(Number(symbol)).fill("") : [pieces[symbol] || ""])
  ).map((piece, index) => {
    const rank = 8 - Math.floor(index / 8);
    const file = index % 8;
    const square = "abcdefgh"[file] + rank;
    const pieceIndex = "♔♕♖♗♘♙♚♛♜♝♞♟".indexOf(piece);
    return { piece, white: pieceIndex < 6, glyph: piece ? "♚♛♜♝♞♟"[pieceIndex % 6] : "",
      letter: piece ? "KQRBNP"[pieceIndex % 6] : "", square, file: square[0], rank, label: piece ? square + " " + piece : square,
      dark: (rank + file) % 2 === 1, selected: square === selected, target: targets.has(square),
      last: square === lastMove.slice(0, 2) || square === lastMove.slice(2, 4) };
  });
  return orientation === "black" ? squares.reverse() : squares;
}

function isLive(status) {
  return status === "created" || status === "started";
}

function gameStatus(status) {
  return ({
    created: "等待接受", started: "对局中", checkmate: "将死", stalemate: "逼和",
    draw: "和棋", resigned: "认输", aborted: "已取消", finished: "已结束"
  })[status] || status;
}

module.exports = { START_FEN, boardFromFen, isLive, gameStatus };
