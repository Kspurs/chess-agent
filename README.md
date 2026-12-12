# Chess Agent

Chess Agent is a local-first chess app. The Web and desktop interface includes news, tactical puzzles, Lichess play, game review, opening
lessons, the chess coach, and connected accounts.

| Feature | Implementation |
| --- | --- |
| News | The API aggregates FIDE and Lichess feeds. Web and WeChat show stories by source. |
| Puzzles | The puzzle service selects puzzles, checks board moves, provides graduated hints, and persists progress. |
| Play | The Lichess adapter handles OAuth, computer games, player challenges, matchmaking, correspondence, and live board and clock updates. |
| Review | The review service analyzes completed games with Stockfish and returns progress, annotations, and key positions. |
| Openings | A shared bilingual catalog supplies legal move sequences for step-by-step study on Web and WeChat. |
| Coach | The model answers chess questions and explains a selected completed review or position using server-provided Stockfish evidence. |

Clients call the feature APIs directly. The coach runs without tools or game
credentials and can explain individual steps in a reviewed best line.
The [Lichess MCP server](apps/lichess-mcp/README.md) runs independently. See the [product architecture](docs/product-architecture.md) for
the API and authentication boundaries.

## Commands

```bash
pnpm install
pnpm lint
pnpm check
pnpm test
STOCKFISH_PATH=/path/to/stockfish pnpm test:stockfish
pnpm eval
pnpm build
```

Run the terminal client after starting the API:

```bash
pnpm --filter @chess-agent/cli start:local
```

Use `CHESS_AGENT_API_URL` for a non-default API address and `CHESS_AGENT_TOKEN`
to use the configured CLI account. Open **Accounts** in Web to authorize Lichess
or link a Chess.com public profile.

The default local model is `qwen3:4b` through Ollama. On macOS, install it with
`brew install ollama`, start it with `brew services start ollama`, and run
`ollama pull qwen3:4b`. Set `MODEL_PROVIDER=openai` and provide
`OPENAI_API_KEY` only when intentionally using the hosted fallback.

Configuration and local/deployment instructions are in
`infrastructure/.env.example`, [ECS deployment and monitoring](infrastructure/README.md), and `docs/mvp.md`.
The cloud Compose stack runs the API with Stockfish, PostgreSQL, Redis, Caddy
and an independent service monitor. Open `/status` with the monitoring token.
Automation can read the same samples at `GET /v1/system/status`.

LoRA fine-tuning for a chess-focused local model lives in `training/`; see
`training/README.md` and `docs/model-training.md`.

Local retrieval-augmented generation is available through `rag/corpus`; see
`docs/rag.md`.

The coach uses the in-repo model runtime by default. The Ollama LangChain
runtime is also available with `AGENT_FRAMEWORK=langchain`.

Repeatable service and agent-quality harnesses are documented in
`docs/harnesses.md`.

To use the mobile news, training, play, and review features, import `apps/miniprogram` into WeChat
Developer Tools. See the [mini program setup guide](apps/miniprogram/README.md).

## Repository map

```text
apps/       API, web, WeChat mini program, CLI, and Tauri desktop shell
packages/   chess domain, event protocol, platform adapters, tools, runtime
services/   Stockfish engine, review pipeline, puzzle training
prompts/    system policy and workflow skills
evaluations deterministic agent-policy scenarios
docs/       architecture, data, MVP, and security decisions
infrastructure containers, proxy, local services, and configuration
```
