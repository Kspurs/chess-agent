#!/usr/bin/env python3
"""Merge JSONL files while preserving line order and skipping blank lines."""

from __future__ import annotations

import argparse
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("inputs", nargs="+", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with args.out.open("w", encoding="utf-8") as output:
        for input_path in args.inputs:
            with input_path.open("r", encoding="utf-8") as handle:
                for raw in handle:
                    line = raw.strip()
                    if not line:
                        continue
                    output.write(line + "\n")
                    count += 1
    print(f"wrote {count} records to {args.out}")


if __name__ == "__main__":
    main()
