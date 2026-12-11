# Chess LoRA fine-tuning

This folder trains a local chess-focused adapter for the conversational agent.
The goal is not to replace Stockfish. Stockfish remains the tactical oracle;
the tuned model should become better at:

- explaining completed-game review moments in plain language;
- choosing the right platform/review/puzzle tools;
- understanding SAN, UCI, FEN, clocks, openings, tactics, and chess vocabulary;
- refusing live-game assistance while still helping with allowed actions.

The existing app already talks to local models through Ollama. The intended flow is:

```text
JSONL chess instruction data
  -> LoRA fine-tune with Hugging Face/PEFT
  -> merge adapter into the base model
  -> convert/quantize to GGUF
  -> register in Ollama
  -> set MODEL_NAME=chess-agent-qwen3
```

## Current local status

`chess-agent-qwen3-lora-smoke` has been trained, merged, and registered in
Ollama from `Qwen3-0.6B`. It proves the pipeline works, but it failed the local
agent acceptance checks for tool calling and basic chess knowledge. Keep the live
API on `qwen3:4b` until a larger or better-trained LoRA passes:

```bash
MODEL_NAME=qwen3:4b RUN_OLLAMA_INTEGRATION=true pnpm test:ollama
```

## 1. Create a Python environment

From the repository root:

```bash
python3 -m venv .venv-training
source .venv-training/bin/activate
pip install -r training/requirements.txt
```

If you have an NVIDIA GPU, install the PyTorch build recommended for your CUDA
version before installing the requirements. On Apple Silicon, this script can use
MPS, but expect smaller batches and slower training.

## 2. Prepare training data

You can start with the included seed examples:

```bash
python training/scripts/validate_dataset.py training/data/samples/agent_chess_sft.jsonl
```

To generate more examples from a PGN file:

```bash
python training/scripts/prepare_from_pgn.py \
  --pgn path/to/games.pgn \
  --out training/data/generated/pgn_sft.jsonl \
  --max-games 200 \
  --min-ply 8
```

To generate tactical examples from a Lichess puzzle CSV:

```bash
python training/scripts/prepare_from_lichess_puzzles.py \
  --csv path/to/lichess_db_puzzle.csv \
  --out training/data/generated/puzzle_sft.jsonl \
  --max-rows 5000 \
  --themes "mate,advantage,fork,pin,skewer,discoveredAttack"
```

The produced files use a simple chat JSONL format:

```json
{"messages":[{"role":"system","content":"..."},{"role":"user","content":"..."},{"role":"assistant","content":"..."}]}
```

## 3. Train the LoRA adapter

Edit `training/configs/qwen3-4b-lora.yaml` if needed, then run:

```bash
python training/scripts/train_lora.py \
  --config training/configs/qwen3-4b-lora.yaml \
  --train training/data/samples/agent_chess_sft.jsonl
```

For a real run, concatenate several JSONL files first:

```bash
mkdir -p training/data/combined
python training/scripts/merge_jsonl.py \
  training/data/samples/agent_chess_sft.jsonl \
  training/data/generated/pgn_sft.jsonl \
  training/data/generated/puzzle_sft.jsonl \
  --out training/data/combined/chess_sft.jsonl
```

Then train with `--train training/data/combined/chess_sft.jsonl`.

For a CPU-only end-to-end smoke run, use the smaller config:

```bash
modelscope download --model Qwen/Qwen3-0.6B \
  --local_dir training/models/qwen3-0.6b

python training/scripts/train_lora.py \
  --config training/configs/qwen3-0.6b-lora-smoke.yaml \
  --train training/data/samples/agent_chess_sft.jsonl
```

Or run the whole CPU-smoke pipeline and register the merged model in Ollama:

```bash
bash training/scripts/train_and_register_ollama.sh
```

If Hugging Face downloads are unstable, set a token or proxy before running:

```bash
export HF_TOKEN=...
export HTTPS_PROXY=http://127.0.0.1:7890
```

## 4. Merge the adapter

```bash
python training/scripts/merge_lora.py \
  --base-model Qwen/Qwen3-4B \
  --adapter training/runs/qwen3-4b-chess-lora/final_adapter \
  --out training/runs/qwen3-4b-chess-merged
```

## 5. Convert to Ollama

Ollama uses GGUF files. The most common route is `llama.cpp`:

```bash
git clone https://github.com/ggerganov/llama.cpp external/llama.cpp
python external/llama.cpp/convert_hf_to_gguf.py \
  training/runs/qwen3-4b-chess-merged \
  --outfile training/runs/qwen3-4b-chess.Q4_K_M.gguf \
  --outtype q4_k_m
```

Create the Ollama model:

```bash
ollama create chess-agent-qwen3 -f training/ollama/Modelfile
ollama run chess-agent-qwen3 "Explain why developing pieces before queen raids matters."
```

Finally set the API config:

```bash
MODEL_PROVIDER=ollama
MODEL_NAME=chess-agent-qwen3
MODEL_BASE_URL=http://127.0.0.1:11434
```

## Data quality notes

- Prefer completed games, puzzle positions, and engine-reviewed moments.
- Do not train the model to give move-by-move live-game advice. The runtime
  policy still blocks this, but training data should reinforce the same behavior.
- Keep tool-selection examples precise. The model should call tools for Lichess
  state, games, reviews, puzzles, and legal move actions instead of hallucinating
  external state.
- Keep Stockfish-derived evaluations clearly grounded: include FEN, best line,
  score, and a short human explanation.
