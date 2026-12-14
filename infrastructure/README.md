# Chess Agent deployment

## ECS host

Use one Linux VM with Docker Engine, Compose v2 with `up --wait`, curl,
OpenSSL, Bash and flock. Point a DNS hostname at the VM and allow inbound
TCP 80 and 443. Restrict SSH to trusted operators. The cloud stack publishes
only Caddy. Keep PostgreSQL, Redis, API, the monitor and model endpoints
private. Caddy manages the HTTPS certificate and proxies the mini program
API, mini program OAuth callback and monitoring routes. Deploy the Web client
and its browser OAuth entry points separately.

From the repository root **on the VM**, run the following for a fresh install.
Replace the example hostname with the actual API hostname.

```sh
API_DOMAIN=chess.example.com ./infrastructure/deploy-ecs.sh --prepare
# Back up infrastructure/.env.cloud securely, then add provider settings.
./infrastructure/deploy-ecs.sh
```

The first command prepares a mode-600 file with random independent app,
database, Redis, encryption and monitor secrets. The second builds the API
image, starts all five containers, waits for health checks and verifies the
public HTTPS routes. Run the second command again after updating the checkout.
Use the same Compose project name on upgrades. The default is
`infrastructure`. Keep local and cloud installations on separate hosts or
use distinct project names and volumes.

For an existing deployment, **restore the original .env.cloud and volumes**
before running the script. The script adds missing database and monitoring
secrets to an older API-only configuration. Use unquoted `KEY=value` entries.
For manually supplied `POSTGRES_PASSWORD`, `REDIS_PASSWORD` and `MONITOR_TOKEN`
use independent `openssl rand -hex 32` values. Back up the updated file.
Keep `CREDENTIAL_ENCRYPTION_KEY_BASE64` stable to recover linked accounts and
sessions. Changing the password in the file alone does not rotate an existing
PostgreSQL role. Never commit or publish populated environment files.

### Private Web on native systemd hosts

For a native (non-Compose) API on 127.0.0.1:3000 with Caddy installed, the
optional `chess-agent-web.service` serves a built `apps/web/dist` from
`/opt/chess-agent/current` on **127.0.0.1:3082 only**. Keep
`LOCAL_SESSION_ENABLED=false`. Install the unit in `/etc/systemd/system`,
reload systemd and enable it after validating `Caddyfile.web-local`.
Restart it with the API when switching releases. This is independent of the
mini program gateway and does not expose the admin dashboard. With a local
port forward to 127.0.0.1:3082, open `http://127.0.0.1:3082/#discover`.
Browser OAuth still requires a reachable callback configured on the API.

### Providers

- Set `WECHAT_APP_ID` and `WECHAT_APP_SECRET` for WeChat login. Build with
  `API_DOMAIN=chess.example.com pnpm build:miniprogram` on the development
  machine and register the HTTPS origin as a request domain.
- Set a project-specific `LICHESS_CLIENT_ID`. The API derives
  `https://<domain>/v1/oauth/lichess/miniprogram` from
  `LICHESS_REDIRECT_URI=https://<domain>/v1/oauth/lichess/callback`.
- Coaching needs a reachable model. The template points at Ollama on
  `host.docker.internal:11434` with `qwen3:4b`. Allow access from the
  container network only or [configure another provider](../docs/model-providers.md).
  Refresh WeChat sessions after changing `AGENT_TIMEOUT_MS`.

## Service status

Open **https://<domain>/status** and enter `MONITOR_TOKEN` from the server
configuration. The browser keeps it in memory for this page only.
`GET /v1/system/status` requires the same token in the `Authorization: Bearer`
header. Missing or invalid credentials return 401. The app login token
cannot grant monitor access. Use HTTPS and keep tokens out of query strings.

```sh
# On the VM, supply the saved token through stdin so it stays out of curl arguments.
sed -n 's/^MONITOR_TOKEN=/Authorization: Bearer /p' infrastructure/.env.cloud |
  curl -fsS -H @- https://chess.example.com/v1/system/status
```

The endpoint returns a cached snapshot with `checkedAt`, `intervalSeconds`,
`stale`, `historyWritable` and `services`. Each service includes `state`,
`latencyMs`, `checkedAt`, `availabilityPercent` and up to 60 samples. The
monitor samples every 30 seconds by default. Set `MONITOR_INTERVAL_SECONDS`
between 5 and 3600. Availability uses only observed up/down results. An
unconfigured or unreachable upstream check can be marked `unconfigured` or
`unknown`. Missing time during a monitor outage is excluded. For health
automation, inspect `stale` and each state. HTTP 200 means the monitor
returned data, including any failures.

| Check | Scope |
| --- | --- |
| Caddy | Internal listener on 9081. Use an external probe for public DNS, TLS and VM outages. |
| Chess API | Fastify process at `/health` |
| PostgreSQL | Schema version and access to the state table |
| Redis | Authenticated PING |
| Stockfish | UCI readiness when idle, process liveness when busy |
| Coach | Configured model in the Ollama or OpenAI-compatible catalog, without inference |
| Lichess | Reachability of a public user status endpoint |
| WeChat | TLS handshake to the login gateway when configured, without a user login |

Only internal clients can call `/internal/*`. The monitor runs separately
and persists samples in `monitor-data`. On native hosts set `MONITOR_HOST=127.0.0.1`
to bind it only to loopback. In Compose leave it unset. When the API stops, independent
probes continue and API-dependent checks become unknown. A Caddy or host
outage also prevents access to the dashboard.

## Data, upgrades and backups

Run **one API replica**. Active watchers, OAuth attempts, session ownership
and review workers remain process-local. PostgreSQL holds persistent product
state. Redis enforces the coaching limit and a Redis failure makes coaching
return 503. The API resumes pending reviews with game IDs after restart.

Keep the original `api-data` volume mounted. At first startup, an existing
`/app/data/state.json` is imported transactionally and left unchanged.
The database becomes authoritative after successful migration. Switching
back to the old file loses visibility of later writes. Before upgrading,
take an encrypted off-host backup of the environment file, volumes and
database. For a running installation, create a logical dump outside the repo.

```sh
umask 077
docker compose --env-file infrastructure/.env.cloud -f infrastructure/compose.cloud.yaml \
  exec -T postgres pg_dump -U chess -Fc chess > "$HOME/chess-$(date +%Y%m%d-%H%M%S).dump"
```

Test restores in an isolated database with `pg_restore --exit-on-error`.
Roll back using a compatible image and the corresponding database backup.
Keep named volumes during redeployment. Avoid `down -v` on a live installation.

## Local development

Native Node runs use the JSON store and in-process rate limiting by default.
See [local setup](../docs/mvp.md). For the local Web stack, configure
`infrastructure/.env` from `.env.example` and run
`docker compose -f infrastructure/compose.yaml up -d --build`. This stack
uses the PostgreSQL and Redis containers with development credentials and
serves Web on port 8080. The independent dashboard belongs to the cloud
stack. Use `STATE_BACKEND=postgres` with `POSTGRES_URL` and
`REDIS_RATE_LIMIT_ENABLED=true` with `REDIS_URL` to opt in from native Node.

For integration tests, set `TEST_POSTGRES_URL` to an isolated test server
with database creation privileges and `TEST_REDIS_URL` to a disposable
instance before running `pnpm test`. The tests create and remove a random
database and use Redis keys with short expirations.
