# Agent framework

The application supports two agent orchestration backends:

- `custom` — the original in-repo runtime in `packages/agent-runtime/src/index.ts`.
- `langchain` — a LangChain ReAct agent in `packages/agent-runtime/src/langchain.ts`.

The API constructs a tool-free coach with either backend. Clients call game,
puzzle and review endpoints directly. The API checks live-game restrictions
and resolves review selections before invoking the model. Standalone tool
evaluations can still supply the executor from `@chess-agent/agent-tools`.

## Use LangChain locally

Set:

```bash
AGENT_FRAMEWORK=langchain
MODEL_PROVIDER=ollama
MODEL_NAME=qwen3:4b
MODEL_BASE_URL=http://127.0.0.1:11434
```

Then start the API normally:

```bash
pnpm --filter @chess-agent/api start:local
```

`AGENT_FRAMEWORK=langchain` currently supports the local Ollama provider. The
OpenAI provider remains available through the original runtime.

## Validate it

Run deterministic tests:

```bash
pnpm test
```

Run the local service harness through LangChain:

```bash
AGENT_FRAMEWORK=langchain pnpm harness:local
```

If you only want to verify API startup, Stockfish, RAG, and session
connection without spending time on a model response:

```bash
AGENT_FRAMEWORK=langchain HARNESS_AGENT_REQUEST=false pnpm harness:local
```
