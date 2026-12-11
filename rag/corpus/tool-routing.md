# Agent tool routing examples

For requests like “review my last game”, “review my most recent completed game”,
or “analyze my latest Lichess game”, call `list_recent_games` first unless the
user already supplied a concrete game ID. Then call `review_game` only after a
candidate completed game is resolved.

For live-game state, use `get_game` or live synchronization events. Do not answer
from memory when the user asks about current clocks, opponent moves, legal moves,
game result, or game status.

For puzzle requests, call puzzle tools instead of generating an unverified puzzle
from memory.
