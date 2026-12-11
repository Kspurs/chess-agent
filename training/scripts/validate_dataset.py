#!/usr/bin/env python3
"""Validate chat-style JSONL fine-tuning data."""

from __future__ import annotations

import json
import sys
from pathlib import Path

VALID_ROLES = {"system", "user", "assistant", "tool"}


def validate(path: Path) -> int:
    count = 0
    with path.open("r", encoding="utf-8") as handle:
        for line_number, raw in enumerate(handle, start=1):
            line = raw.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as error:
                raise SystemExit(f"{path}:{line_number}: invalid JSON: {error}") from error

            messages = record.get("messages")
            if not isinstance(messages, list) or len(messages) < 2:
                raise SystemExit(f"{path}:{line_number}: expected messages list with at least two entries")

            has_user = False
            has_assistant = False
            for index, message in enumerate(messages):
                if not isinstance(message, dict):
                    raise SystemExit(f"{path}:{line_number}: message {index} must be an object")
                role = message.get("role")
                content = message.get("content")
                if role not in VALID_ROLES:
                    raise SystemExit(f"{path}:{line_number}: message {index} has invalid role {role!r}")
                if not isinstance(content, str) or not content.strip():
                    raise SystemExit(f"{path}:{line_number}: message {index} must have non-empty content")
                has_user = has_user or role == "user"
                has_assistant = has_assistant or role == "assistant"

            if not has_user or not has_assistant:
                raise SystemExit(f"{path}:{line_number}: expected at least one user and assistant message")
            count += 1
    return count


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("usage: validate_dataset.py DATASET.jsonl [MORE.jsonl ...]")
    total = 0
    for arg in sys.argv[1:]:
        path = Path(arg)
        count = validate(path)
        print(f"ok {path}: {count} records")
        total += count
    print(f"validated {total} records")


if __name__ == "__main__":
    main()
