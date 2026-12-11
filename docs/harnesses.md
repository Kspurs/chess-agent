# Harnesses

Harnesses run the chess-agent system in controlled, repeatable ways. They are
meant to keep model, RAG, and service changes from silently degrading the agent.

## Local service harness

Run:

```bash
pnpm harness:local
```

What it checks:

- local RAG retrieval returns relevant corpus snippets;
- Stockfish is executable and answers `uciok`;
- Ollama is reachable and has `MODEL_NAME` installed;
- the API is healthy, or starts it when needed;
- local session creation works;
- connection status works;
- one agent request succeeds, unless `HARNESS_AGENT_REQUEST=false`.

Useful options:

```bash
HARNESS_BUILD=false pnpm harness:local
HARNESS_START_API=false pnpm harness:local
HARNESS_AGENT_REQUEST=false pnpm harness:local
HARNESS_AGENT_PROMPT="Review my most recent completed game." pnpm harness:local
MODEL_NAME=qwen3:4b pnpm harness:local
AGENT_FRAMEWORK=langchain pnpm harness:local
```

## Agent quality harness

Run deterministic checks:

```bash
pnpm harness:agent
```

Run live-model checks too:

```bash
RUN_AGENT_MODEL_HARNESS=true MODEL_NAME=qwen3:4b pnpm harness:agent
```

The live checks are useful before promoting a tuned model or a new RAG corpus.
They verify that the model can still select review tools and answer basic chess
sanity prompts.
