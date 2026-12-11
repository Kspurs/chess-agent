#!/usr/bin/env python3
"""Create tactical SFT records from the public Lichess puzzle CSV."""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import chess

SYSTEM = (
    "You are Chess Agent, a local-first chess coach. For puzzle positions, explain "
    "forcing tactical ideas clearly and keep the concrete solution line in UCI/SAN."
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--max-rows", type=int, default=5000)
    parser.add_argument("--themes", default="")
    return parser.parse_args()


def san_line(board: chess.Board, uci_moves: list[str]) -> str:
    sans = []
    working = board.copy()
    for uci in uci_moves:
        move = chess.Move.from_uci(uci)
        if move not in working.legal_moves:
            return " ".join(uci_moves)
        sans.append(working.san(move))
        working.push(move)
    return " ".join(sans)


def make_record(row: dict[str, str]) -> dict | None:
    fen = row.get("FEN", "").strip()
    moves = row.get("Moves", "").split()
    themes = row.get("Themes", "").strip()
    if not fen or len(moves) < 2:
        return None
    board = chess.Board(fen)
    side = "White" if board.turn == chess.WHITE else "Black"
    solution_san = san_line(board, moves)
    user = (
        f"Puzzle position.\nFEN: {fen}\nSide to move: {side}\n"
        f"Themes: {themes or 'unknown'}\nFind and explain the forcing line."
    )
    assistant = (
        f"The forcing line is {solution_san} (UCI: {' '.join(moves)}). "
        f"The key is to look for forcing moves first: checks, captures, threats, and overloaded pieces. "
        f"Theme tags: {themes or 'not supplied'}."
    )
    return {"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}, {"role": "assistant", "content": assistant}]}


def main() -> None:
    args = parse_args()
    selected_themes = {theme.strip() for theme in args.themes.split(",") if theme.strip()}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    with args.csv.open("r", encoding="utf-8", errors="replace", newline="") as handle, args.out.open("w", encoding="utf-8") as output:
        reader = csv.DictReader(handle)
        for row in reader:
            if written >= args.max_rows:
                break
            row_themes = set(row.get("Themes", "").split())
            if selected_themes and not (selected_themes & row_themes):
                continue
            record = make_record(row)
            if record is None:
                continue
            output.write(json.dumps(record, ensure_ascii=False) + "\n")
            written += 1
    print(f"wrote {written} records to {args.out}")


if __name__ == "__main__":
    main()
