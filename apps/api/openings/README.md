# Opening lines

Source: [lichess-org/chess-openings, 48a8c0e733](https://github.com/lichess-org/chess-openings/tree/48a8c0e733facfdc9a3723fe882e51ec28014074), [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

`lines.tsv` concatenates the five ECO volumes a.tsv through e.tsv in order,
keeping the ECO and English name columns and removing PGN move numbers
from the last column. Identically named lines with different moves are intentional.

To update, pin the new source revision, concatenate the data rows and strip
the move numbers. Review the family guides in `src/opening-guides.ts` and run
the opening tests: they check the complete catalog, including SAN legality.
The Chinese introductions are separate editorial content.
