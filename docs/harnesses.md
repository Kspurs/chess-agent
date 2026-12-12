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
- Ollama is reachable and has `MODEL_NAME` installed when testing the coach;
- the API is healthy, or starts it when needed;
- local session creation works;
- connection status works;
- the openings catalog and puzzle profile are available;
- the coach answers a chess question, unless `HARNESS_AGENT_REQUEST=false`.

Useful options:

```bash
HARNESS_BUILD=false pnpm harness:local
HARNESS_START_API=false pnpm harness:local
HARNESS_AGENT_REQUEST=false pnpm harness:local
HARNESS_AGENT_PROMPT="Why is castling useful?" pnpm harness:local
MODEL_NAME=qwen3:4b pnpm harness:local
AGENT_FRAMEWORK=langchain pnpm harness:local
```

## Coach diagnostics

Filter API logs by `[agent]` and request ID to correlate the mode (chat, review
or variation), duration in milliseconds, step count and reported token usage.
Failures log a code instead of model text. A model timeout returns HTTP 504.
The service harness allows the server budget plus 30 seconds for transport.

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
These evaluations exercise the standalone tool runtime and basic chess prompts.
The configured API coach is exercised in the product workflow tests.
