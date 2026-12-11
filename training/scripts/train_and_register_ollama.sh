#!/usr/bin/env bash
set -euo pipefail

CONFIG="${CONFIG:-training/configs/qwen3-0.6b-lora-smoke.yaml}"
TRAIN_DATA="${TRAIN_DATA:-training/data/samples/agent_chess_sft.jsonl}"
BASE_MODEL="${BASE_MODEL:-training/models/qwen3-0.6b}"
ADAPTER_DIR="${ADAPTER_DIR:-training/runs/qwen3-0.6b-chess-lora-smoke/final_adapter}"
MERGED_DIR="${MERGED_DIR:-training/runs/qwen3-0.6b-chess-merged-smoke}"
OLLAMA_MODEL="${OLLAMA_MODEL:-chess-agent-qwen3-lora-smoke}"

PYTHON="${PYTHON:-.venv-training/bin/python}"

if [ ! -x "$PYTHON" ]; then
  echo "Missing training Python at $PYTHON. Create it with:"
  echo "  python3.12 -m venv .venv-training"
  echo "  .venv-training/bin/pip install -r training/requirements.txt"
  exit 1
fi

"$PYTHON" training/scripts/validate_dataset.py "$TRAIN_DATA"
"$PYTHON" training/scripts/train_lora.py --config "$CONFIG" --train "$TRAIN_DATA"
"$PYTHON" training/scripts/merge_lora.py --base-model "$BASE_MODEL" --adapter "$ADAPTER_DIR" --out "$MERGED_DIR"

cat > "$MERGED_DIR/Modelfile" <<EOF
FROM ./

PARAMETER temperature 0.2
PARAMETER num_ctx 8192

SYSTEM """
You are Chess Agent, a local-first chess coach and tool-using assistant.
Use tools for Lichess state, legal moves, reviews, puzzles, and platform actions.
Do not provide live-game move assistance. For completed games and puzzles, explain
ideas clearly with concrete chess evidence.
"""
EOF

(
  cd "$MERGED_DIR"
  ollama create "$OLLAMA_MODEL" --experimental -f Modelfile
)

echo
echo "Registered Ollama model: $OLLAMA_MODEL"
echo "Use it with the chess-agent API:"
echo "  MODEL_PROVIDER=ollama"
echo "  MODEL_NAME=$OLLAMA_MODEL"
echo "  MODEL_BASE_URL=http://127.0.0.1:11434"
