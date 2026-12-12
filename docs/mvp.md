# Chess Agent MVP

Web and WeChat use feature APIs for Lichess play, news, openings, tactical
puzzles and Stockfish reviews. The coach answers chess questions and can
explain a verified position in a completed review. It has no game tools.
The CLI also talks to the coach. See [product architecture](product-architecture.md)
and the [separate Lichess MCP service](../apps/lichess-mcp/README.md).

## Run locally

1. Install Node 24, pnpm 11.7 and Stockfish. Run `pnpm install --frozen-lockfile`
   and `pnpm build` from the repository root.
2. Copy `infrastructure/.env.example` to `infrastructure/.env`. Generate a
   random `APP_TOKEN` with `openssl rand -hex 32` and a separate
   `CREDENTIAL_ENCRYPTION_KEY_BASE64` with `openssl rand -base64 32`.
   Keep both on the server. Set your own `LICHESS_CLIENT_ID`.
3. For host-native development, set the following values and the absolute
   `STOCKFISH_PATH` in that file. Leave `RAG_CORPUS_DIRS` empty to use
   repository-relative defaults.

   ```dotenv
   HOST=127.0.0.1
   PORT=3000
   DATA_DIR=./data
   RAG_CORPUS_DIRS=
   MODEL_BASE_URL=http://127.0.0.1:11434
   LICHESS_REDIRECT_URI=http://localhost:5173/v1/oauth/lichess/callback
   ```

4. Start Ollama and run `ollama pull qwen3:4b` for local coaching, or
   [configure another provider](model-providers.md).
5. Run `pnpm --filter @chess-agent/api start:local` and, in a second shell,
   `pnpm --filter @chess-agent/web dev`. Open `http://localhost:5173`.
   Web signs in with a browser cookie. If you change the API port, also set
   `CHESS_AGENT_API_URL` for Vite and CLI and update `apps/miniprogram/config.js`.
6. In **Accounts**, connect Lichess. In **Review**, choose a completed
   standard game and select **Run Stockfish review**. Select a critical
   moment, advance through the best line, and ask the coach about that position
   after all live games have ended.

For [Docker Compose](../infrastructure/README.md) use the container settings
in the template and the Web callback on port 8080. For the
[WeChat mini program](../apps/miniprogram/README.md) use the corresponding
AppID, server secret and a public HTTPS domain on devices.

## Desktop

The Tauri 2 shell in `apps/desktop` loads the Web bundle. Install the Rust
toolchain and platform prerequisites before running
`pnpm --filter @chess-agent/desktop dev` or `build`. Native distribution
also requires platform signing credentials.
