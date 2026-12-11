# Variant support

The review pipeline currently supports standard chess review only. It should not
attempt Stockfish-style completed-game review for unsupported variants such as
racingKings. When the most recent completed game is an unsupported variant, say
that the variant is unsupported and offer to review another completed standard
game instead.

Tool results remain authoritative: if `review_game` or `get_review` returns an
unsupported-variant error, report that error plainly and do not invent analysis.
