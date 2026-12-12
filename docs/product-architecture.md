# Product architecture

Web and the WeChat mini program share feature APIs, including standard Lichess
play, game reviews, tactical puzzles, openings, and the coach. The clients have
separate authentication flows.

| Area | API | Owner of the state |
| --- | --- | --- |
| Accounts | `POST /v1/session`, `GET /v1/connection`, `POST /v1/oauth/lichess/start`, `GET /v1/oauth/lichess/callback`, `POST /v1/accounts/chesscom` | Per-browser session and server-side account links |
| News | `GET /v1/news` | Feed reader and per-source cache |
| Opening study | `GET /v1/openings` | Reviewed lesson lines replayed through `ChessRules` |
| Puzzle training | `POST /v1/puzzles`, `POST /v1/puzzles/:id/moves`, `POST /v1/puzzles/:id/hints`, `GET /v1/puzzles/profile` | Puzzle service and progress store |
| Lichess play | `GET /v1/games`, `POST /v1/games`, `POST /v1/games/:id/session`, `POST /v1/games/:id/moves`, `POST /v1/games/:id/actions` | Lichess Board API and challenge API, plus the API event stream |
| Completed-game review | `POST /v1/reviews`, `GET /v1/reviews/:jobId` | Review jobs and Stockfish evidence |
| Coach | `POST /v1/agent/runs` | User conversation and optional evidence from an owned review job |

## Play and review

The API uses the requesting user's stored Lichess OAuth credentials. Moves carry
the last observed game revision and are checked against the player's color.
Closing the game leaves its state on Lichess. Matchmaking leases keep the
Lichess seek open only while a client is waiting. The mini program polls the
existing event snapshot API with a cursor to synchronize board and clocks. Clients can open a recent game and
follow new board and clock events through the existing session event stream.

A review starts from a completed standard game owned by the requesting Lichess
account. The client polls the review job, then uses its scored positions and
critical moments to explore the game and the best lines. A coach request can
include `review: { jobId, ply?, variationStep? }`. The zero-based ply selects a
position from the played game. For a critical moment, a positive variationStep
selects a half-move in its best line starting from the position before the
mistake. The API verifies job ownership, checks the step against the stored
line and replays it to derive the displayed FEN. Scores refer only to analyzed
positions. Omit variationStep when returning to the played game. Both clients
save the latest review job ID locally and request it when reopening the game.
The API rechecks ownership on every read. The coach has no business tools.
Coaching and standalone position analysis pause while the connected Lichess
account has an ongoing game.

## Connected accounts

Open **Accounts** in Web. Lichess uses OAuth PKCE. The callback must arrive in
the browser session that started the authorization. The server encrypts the
Lichess token and uses it for board play and game history. Disconnecting removes
the stored token and attempts to revoke it on Lichess.

Chess.com links a username after checking its [Published Data API](https://www.chess.com/news/view/published-data-api).
The link exposes the public profile. Ownership verification and gameplay access
would require a separate Chess.com authorization integration.

By default, Web uses a signed, renewing browser session. Bindings and training
progress follow that browser profile. Clearing its cookies or using another
browser creates a separate session. WeChat exchanges a Mini Program login code for a signed API session. Lichess
authorization in the browser is staged until the initiating WeChat user confirms
the returned account. It uses the sibling `/v1/oauth/lichess/miniprogram` callback.

Set `LICHESS_REDIRECT_URI` to the Web origin plus `/v1/oauth/lichess/callback`.
Use `http://localhost:5173/v1/oauth/lichess/callback` for the Vite dev server,
port 8080 for the supplied Compose Web proxy, and HTTPS for a remote deployment.
Start authorization on the same hostname as the callback. A private, single-user
installation can set `LOCAL_SESSION_ENABLED=true` to use existing data and
credentials under `APP_USER_ID`. Leave this setting disabled on shared deployments.
