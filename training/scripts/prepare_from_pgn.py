#!/usr/bin/env python3
"""Create chess coaching SFT records from completed PGN games."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import chess
import chess.pgn

SYSTEM = (
    "You are Chess Agent, a local-first chess coach. Explain completed-game "
    "positions from concrete board evidence. Do not provide live-game move assistance."
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pgn", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--max-games", type=int, default=200)
    parser.add_argument("--min-ply", type=int, default=8)
    parser.add_argument("--sample-every", type=int, default=10)
    return parser.parse_args()


def result_text(result: str) -> str:
    return {
        "1-0": "White eventually won.",
        "0-1": "Black eventually won.",
        "1/2-1/2": "The game was drawn.",
    }.get(result, "The final result is unknown.")


def legal_move_summary(board: chess.Board, limit: int = 12) -> str:
    moves = []
    for move in list(board.legal_moves)[:limit]:
        moves.append(board.san(move))
    suffix = "" if board.legal_moves.count() <= limit else ", ..."
    return ", ".join(moves) + suffix


def make_record(board: chess.Board, next_move: chess.Move, headers: chess.Headers) -> dict:
    san = board.san(next_move)
    turn = "White" if board.turn == chess.WHITE else "Black"
    opening = headers.get("Opening", "unknown opening")
    user = (
        f"Completed game position from {opening}.\n"
        f"FEN: {board.fen()}\n"
        f"Side to move: {turn}\n"
        f"Legal candidate moves include: {legal_move_summary(board)}\n"
        f"The game continuation was {san}. Explain the practical idea and what a club player should learn."
    )
    assistant = (
        f"The played move {san} should be understood in context, not as a universal best move. "
        f"In this position {turn} should compare it with the legal candidate moves, ask what it changes "
        f"about development, king safety, center control, and tactics, then verify concrete variations with an engine. "
        f"{result_text(headers.get('Result', '*'))}"
    )
    return {"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}, {"role": "assistant", "content": assistant}]}


def main() -> None:
    args = parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    games = 0
    with args.pgn.open("r", encoding="utf-8", errors="replace") as handle, args.out.open("w", encoding="utf-8") as output:
        while games < args.max_games:
            game = chess.pgn.read_game(handle)
            if game is None:
                break
            games += 1
            board = game.board()
            for ply, move in enumerate(game.mainline_moves(), start=1):
                if ply >= args.min_ply and ply % args.sample_every == 0 and not board.is_game_over(claim_draw=True):
                    output.write(json.dumps(make_record(board, move, game.headers), ensure_ascii=False) + "\n")
                    written += 1
                board.push(move)
    print(f"read {games} games; wrote {written} records to {args.out}")


if __name__ == "__main__":
    main()
