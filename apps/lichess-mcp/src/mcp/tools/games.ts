import type { RequestContext } from "../../context/request-context.js";
import type { LichessClient } from "../../lichess/client.js";

export interface GameTools {
  getGame(context: RequestContext, input: { readonly gameId: string }): ReturnType<LichessClient["getGame"]>;
  getMyRecentGames(context: RequestContext, input: { readonly limit: number }): ReturnType<LichessClient["getMyRecentGames"]>;
}

export function createGameTools(client: LichessClient): GameTools {
  return {
    getGame: (context, input) => client.getGame(context, input.gameId),
    getMyRecentGames: (context, input) => client.getMyRecentGames(context, input.limit)
  };
}
