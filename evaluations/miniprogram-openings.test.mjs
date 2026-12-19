import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

function load(file, context) {
  const url = new URL("../apps/miniprogram/" + file + ".js", import.meta.url);
  runInNewContext(readFileSync(url, "utf8"), context);
}

it("loads a variation, jumps to a ply, and restores the original route", async () => {
  const start = { fen: "start" };
  const lesson = { id: "italian", name: "Italian Game", nameZh: "意大利开局", positions: [start, { fen: "after", san: "e4" }] };
  const browse = vi.fn()
    .mockResolvedValueOnce({ items: [lesson] })
    .mockResolvedValueOnce({ items: [{ eco: "C50", name: "Italian Game: Test", moves: "e4 e5" }] })
    .mockResolvedValueOnce({ positions: [...lesson.positions, { fen: "end", san: "e5", uci: "e7e5" }] });
  let page;
  load("pages/openings/index", {
    require: () => ({ browse }),
    Page: (config) => { page = { ...config, setData(data) { Object.assign(this.data, data); } }; }
  });
  await page.loadLessons();
  expect(page.data.lines).toHaveLength(2);
  await page.selectLine({ detail: { value: "1" } });
  expect(browse).toHaveBeenLastCalledWith("/v1/openings/replay?moves=e4%20e5");
  expect(page.data).toMatchObject({ fen: "end", step: 2, lastMove: "e7e5" });
  page.jump({ currentTarget: { dataset: { ply: 1 } } });
  expect(page.data.fen).toBe("after");
  await page.selectLine({ detail: { value: "0" } });
  expect(page.data.lesson.positions).toEqual(lesson.positions);
});

it("restores board styles and keeps piece color and labels on both orientations", () => {
  const module = {};
  load("lib/chess", { module });
  const { START_FEN, boardFromFen } = module.exports;
  for (const side of ["black", "white"]) {
    const board = boardFromFen(START_FEN, side, "", [], "");
    expect(board.find((square) => square.square === "b1")).toMatchObject({ white: true, letter: "N", glyph: "♞" });
    expect(board.find((square) => square.square === "e8")).toMatchObject({ white: false, letter: "K", glyph: "♚" });
  }
  const store = new Map();
  let board;
  load("components/board/index", {
    require: () => module.exports,
    wx: { getStorageSync: (key) => store.get(key), setStorageSync: (key, value) => store.set(key, value) },
    Component: (config) => { board = { ...config.methods, data: config.data, setData(data) { Object.assign(this.data, data); } }; }
  });
  board.changeStyle({ currentTarget: { dataset: { field: "palette" } }, detail: { value: "2" } });
  board.changeStyle({ currentTarget: { dataset: { field: "shape" } }, detail: { value: "1" } });
  board.setData({ palette: 0, shape: 0 });
  board.restoreStyle();
  expect(board.data).toMatchObject({ palette: 2, shape: 1 });
});
