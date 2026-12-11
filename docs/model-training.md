# Model training plan

The application can run a fine-tuned local model without changing the API. The
API already uses Ollama when `MODEL_PROVIDER=ollama`; after training, only
`MODEL_NAME` needs to change.

## Recommended first milestone

Train a small LoRA adapter for behavior and chess explanations, not raw move
strength:

1. Seed the dataset with policy/tool-use examples.
2. Add completed-game review examples grounded by Stockfish output.
3. Add puzzle examples from the licensed Lichess puzzle CSV.
4. Run a short LoRA job on a Qwen-family base model.
5. Merge, quantize to GGUF, register in Ollama, and run existing agent evals.

## Why this is safer

The platform has deterministic chess rules, legal move validation, Lichess state,
and Stockfish. Fine-tuning the model to “play chess from memory” would make it
more confident but not necessarily more correct. Fine-tuning it to explain,
classify intent, call tools, and respect live-game boundaries directly improves
the agent users interact with.

## Acceptance checks

- The model still refuses live-game move advice.
- “Review my last game” selects review/recent-game tools instead of hallucinating.
- Review explanations mention supplied FEN, SAN/UCI, and engine score.
- Puzzle explanations produce the supplied forcing line and a human idea.
- Existing TypeScript tests and behavior evaluations still pass with the new
  `MODEL_NAME` in an Ollama integration run.

## Current local smoke result

The CPU-friendly `Qwen3-0.6B` LoRA smoke run proves the training, merge, and
Ollama registration pipeline works, but it is not service-quality yet. In local
integration testing it failed tool selection and basic chess-knowledge checks.
Keep the production app on `qwen3:4b` until a larger tuned model passes the
acceptance checks above.
