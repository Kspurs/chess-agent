# Infrastructure

## Local services

`docker compose up --build` starts the API, web proxy, PostgreSQL, and Redis. The
vertical slice persists encrypted credentials, agent sessions, and history in the
mounted API data volume. PostgreSQL and Redis establish the production migration
boundary without changing domain interfaces.

Required secrets are documented in `.env.example`. Never commit populated `.env`
files. Stockfish runs in the API image with one thread, bounded hash, request depth
limits, and a bounded worker pool.

The API uses Ollama at `MODEL_BASE_URL` by default. A host-native API normally uses
`http://127.0.0.1:11434`; the Docker API uses `http://host.docker.internal:11434`.
The selected model must support native tool calling. `qwen3:4b` is the lightweight
default for 8 GB Apple Silicon systems.

## Cloud HTTPS API for WeChat

Use one Linux VM with Docker Compose, a DNS hostname that points to the VM, and
inbound TCP ports 80 and 443. The API container stays on the internal network;
Caddy obtains the HTTPS certificate and proxies requests. This target serves the
mini program API and mini program OAuth callback. The Web app needs its own
deployment and Web OAuth entry points.

From the repository root, create `infrastructure/.env.cloud` from
`infrastructure/.env.example` on the VM. Set `API_DOMAIN` to the hostname
without a scheme or path. Generate independent random values for `APP_TOKEN`
(`openssl rand -hex 32`) and `CREDENTIAL_ENCRYPTION_KEY_BASE64`
(`openssl rand -base64 32`). Keep the encryption key stable and back it up with
the API data because it is needed to recover accounts and sessions.

Set `LICHESS_REDIRECT_URI` to `https://<API_DOMAIN>/v1/oauth/lichess/callback`;
the API derives the mini program callback
`https://<API_DOMAIN>/v1/oauth/lichess/miniprogram` from it. Use a project-specific
`LICHESS_CLIENT_ID`. Set `WECHAT_APP_ID` and `WECHAT_APP_SECRET` on the VM when
testing login. The public news and opening APIs work without those WeChat values.
For coaching, set `MODEL_BASE_URL` to a model reachable from the container or
configure your hosted provider. `host.docker.internal` from the local template
assumes a desktop Docker host and is not a cloud model endpoint.

```sh
docker compose --env-file infrastructure/.env.cloud -f infrastructure/compose.cloud.yaml config --quiet
docker compose --env-file infrastructure/.env.cloud -f infrastructure/compose.cloud.yaml up -d --build
curl --fail --show-error https://<API_DOMAIN>/health
curl --fail --show-error https://<API_DOMAIN>/v1/openings
curl --fail --show-error https://<API_DOMAIN>/v1/news
```

On the development machine, replace the example hostname in
`API_DOMAIN=chess.example.com pnpm build:miniprogram` with the deployed hostname.
Import the resulting directory into WeChat Developer Tools and register the
same HTTPS origin as a request domain for device use. Keep this deployment to one API replica. The API uses a local JSON
store on a named volume and holds active sessions and jobs in memory. Keep the
volume on upgrades and schedule backups.

On startup, the API resumes queued and running reviews with saved game IDs
using the existing engine cache. Older interrupted jobs without a game ID
require a new review. The mini program receives `AGENT_TIMEOUT_MS` at sign-in
and reserves 30 extra seconds for API processing and network transit. After
changing the budget, refresh the WeChat session. The local Web proxy waits
360 seconds. Increase its read timeout when using longer model budgets.

## Planned production units

- Web static assets behind a TLS CDN/reverse proxy
- Stateless API replicas
- Review/Stockfish workers with CPU and memory limits
- PostgreSQL with point-in-time recovery and encrypted backups
- Redis for sessions, queues, rate limits, and event fan-out

Health checks cover process liveness, database/Redis connectivity, queue age, and
engine readiness. Metrics include request/error latency, tool denials, model usage,
Lichess 429s, engine queue depth, analysis duration, and agent step-limit failures.
Trace IDs connect API requests, tool audits, and background jobs without recording
private reasoning or credentials.

Deploy migrations before application rollout, use rolling health-gated releases,
and retain the previous image for rollback. Restore backups in a scheduled drill.
