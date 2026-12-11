import type { RequestContext } from "../../context/request-context.js";
import type { LichessClient } from "../../lichess/client.js";

export interface AnalysisTools {
  getUser(context: RequestContext, input: { readonly username: string }): ReturnType<LichessClient["getUser"]>;
  getDailyPuzzle(context: RequestContext): ReturnType<LichessClient["getDailyPuzzle"]>;
  getOpeningExplorer(context: RequestContext, input: { readonly fen: string; readonly moves: number }): ReturnType<LichessClient["getOpeningExplorer"]>;
}

export function createAnalysisTools(client: LichessClient): AnalysisTools {
  return {
    getUser: (context, input) => client.getUser(context, input.username),
    getDailyPuzzle: (context) => client.getDailyPuzzle(context),
    getOpeningExplorer: (context, input) => client.getOpeningExplorer(context, input.fen, input.moves)
  };
}
