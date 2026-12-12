# Architecture decisions

## Product request paths

Web, WeChat and the CLI share a Fastify API. Web uses a signed browser cookie,
WeChat exchanges a login code for a signed bearer token, and the CLI can use a
private application token. See [product architecture](product-architecture.md)
for the endpoint map and account linking flows.

```text
Web / WeChat / CLI
        |
Fastify API
        +-- game workflows --> Lichess adapter and chess.js
        +-- completed reviews --> Stockfish worker and analysis cache
        +-- puzzle training --> puzzle service and progress store
        +-- openings and news --> lesson catalog and feed cache
        +-- chess coach --> authorized review evidence, optional RAG, model
```

Clients send game actions directly to feature endpoints. The API checks
ownership, position revision and side to move. The Lichess adapter owns
provider-specific requests, stream parsing and rate-limit backoff. Web uses
SSE and WeChat polls event snapshots. Both poll review jobs.

The API blocks standalone position analysis and coaching while the linked
Lichess account has an ongoing game. The coach works without provider
credentials or tools. The standalone tool executor is still exercised by
[agent evaluations](harnesses.md). The independent
[Lichess MCP server](../apps/lichess-mcp/README.md) exposes read-only
Lichess data tools and account linking with its own OAuth and PostgreSQL setup.

## Storage and deployment

Run a single product API replica. Compose uses PostgreSQL and the native
development default uses a local JSON file. The selected store
holds encrypted provider credentials, conversations, training progress, session
events, analysis results and reviews. Active game watchers, challenge leases,
session ownership and OAuth attempts are process-local. On startup, the API
reloads pending reviews with a game ID and rechecks the game against Lichess.
The persistent Stockfish cache supplies results for previously analyzed positions.

Redis enforces the per-user coaching request limit in both Compose stacks.
The cloud monitor samples dependencies on its own timer and serves the latest
results through Caddy even during API outages. See [data model](data-model.md) and
[deployment guidance](../infrastructure/README.md).
