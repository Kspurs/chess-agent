import type { RequestContext } from "../../context/request-context.js";
import type { LichessOAuthCoordinator } from "../../auth/lichess-oauth.js";
import type { LichessClient } from "../../lichess/client.js";

export interface AccountTools {
  connectionStatus(context: RequestContext): ReturnType<LichessClient["connectionStatus"]>;
  startOAuth(context: RequestContext, redirectAfterConnect?: string): Promise<{ readonly authorizationUrl: string }>;
  getMyAccount(context: RequestContext): ReturnType<LichessClient["getMyAccount"]>;
}

export function createAccountTools(client: LichessClient, oauth: LichessOAuthCoordinator): AccountTools {
  return {
    connectionStatus: (context) => client.connectionStatus(context),
    startOAuth: async (context, redirectAfterConnect) => ({
      authorizationUrl: (await oauth.start(context, redirectAfterConnect)).href
    }),
    getMyAccount: (context) => client.getMyAccount(context)
  };
}
