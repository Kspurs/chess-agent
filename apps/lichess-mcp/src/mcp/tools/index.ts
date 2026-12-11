import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LichessOAuthCoordinator } from "../../auth/lichess-oauth.js";
import { LichessOAuthError } from "../../auth/lichess-oauth.js";
import { createRequestContext, type RequestContext } from "../../context/request-context.js";
import { LichessApiError, LichessNotConnectedError, type LichessClient } from "../../lichess/client.js";
import type { AuditService } from "../../security/audit.js";
import { createAccountTools } from "./account.js";
import { createAnalysisTools } from "./analysis.js";
import { createGameTools } from "./games.js";

export interface ToolRegistryDependencies {
  readonly lichess: LichessClient;
  readonly oauth: LichessOAuthCoordinator;
  readonly audit: AuditService;
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true
} as const;

export function registerTools(server: McpServer, dependencies: ToolRegistryDependencies): void {
  const account = createAccountTools(dependencies.lichess, dependencies.oauth);
  const games = createGameTools(dependencies.lichess);
  const analysis = createAnalysisTools(dependencies.lichess);

  server.registerTool(
    "lichess_connection_status",
    {
      title: "Lichess connection status",
      description: "Check whether the authenticated MCP user has connected a Lichess account.",
      inputSchema: z.object({}),
      annotations: readOnlyAnnotations
    },
    async (_input, ctx) => runTool(dependencies, ctx, "lichess.connection_status", undefined, (request) => account.connectionStatus(request))
  );

  server.registerTool(
    "lichess_start_oauth",
    {
      title: "Connect a Lichess account",
      description: "Create a short-lived Lichess OAuth PKCE authorization URL for the authenticated MCP user.",
      inputSchema: z.object({
        redirectAfterConnect: z.string().max(500).default("/").describe("Local path to open after OAuth completes")
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    async ({ redirectAfterConnect }, ctx) => runTool(
      dependencies,
      ctx,
      "lichess.oauth.start",
      undefined,
      (request) => account.startOAuth(request, redirectAfterConnect)
    )
  );

  server.registerTool(
    "lichess_get_my_profile",
    {
      title: "Get my Lichess profile",
      description: "Read the Lichess profile connected to the authenticated MCP user.",
      inputSchema: z.object({}),
      annotations: readOnlyAnnotations
    },
    async (_input, ctx) => runTool(dependencies, ctx, "lichess.account.read", "self", (request) => account.getMyAccount(request))
  );

  server.registerTool(
    "lichess_get_user",
    {
      title: "Get a Lichess user",
      description: "Read a public Lichess user profile by username.",
      inputSchema: z.object({ username: z.string().min(1).max(30) }),
      annotations: readOnlyAnnotations
    },
    async ({ username }, ctx) => runTool(dependencies, ctx, "lichess.user.read", username, (request) => analysis.getUser(request, { username }))
  );

  server.registerTool(
    "lichess_get_my_recent_games",
    {
      title: "Get my recent Lichess games",
      description: "Read up to 50 recent games for the Lichess account connected to the authenticated MCP user.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(10) }),
      annotations: readOnlyAnnotations
    },
    async ({ limit }, ctx) => runTool(
      dependencies,
      ctx,
      "lichess.games.list",
      "self",
      async (request) => ({ games: await games.getMyRecentGames(request, { limit }) })
    )
  );

  server.registerTool(
    "lichess_get_game",
    {
      title: "Get a Lichess game",
      description: "Read one Lichess game, including moves, clocks, opening metadata and PGN when available.",
      inputSchema: z.object({ gameId: z.string().regex(/^[A-Za-z0-9]{8,12}$/u) }),
      annotations: readOnlyAnnotations
    },
    async ({ gameId }, ctx) => runTool(dependencies, ctx, "lichess.game.read", gameId, (request) => games.getGame(request, { gameId }))
  );

  server.registerTool(
    "lichess_get_daily_puzzle",
    {
      title: "Get the daily Lichess puzzle",
      description: "Read today's public Lichess puzzle.",
      inputSchema: z.object({}),
      annotations: readOnlyAnnotations
    },
    async (_input, ctx) => runTool(dependencies, ctx, "lichess.puzzle.daily", undefined, (request) => analysis.getDailyPuzzle(request))
  );

  server.registerTool(
    "lichess_get_opening_explorer",
    {
      title: "Query the Lichess opening explorer",
      description: "Read aggregate Lichess opening statistics for a FEN position.",
      inputSchema: z.object({
        fen: z.string().min(7).max(200),
        moves: z.number().int().min(1).max(30).default(12)
      }),
      annotations: readOnlyAnnotations
    },
    async ({ fen, moves }, ctx) => runTool(
      dependencies,
      ctx,
      "lichess.opening.read",
      undefined,
      (request) => analysis.getOpeningExplorer(request, { fen, moves })
    )
  );
}

async function runTool(
  dependencies: ToolRegistryDependencies,
  serverContext: ServerContext,
  action: string,
  target: string | undefined,
  operation: (context: RequestContext) => Promise<unknown>
) {
  const request = createRequestContext(serverContext.http?.authInfo, serverContext.mcpReq.signal);
  try {
    const value = await operation(request);
    await dependencies.audit.record(request, {
      action,
      ...(target === undefined ? {} : { target }),
      outcome: "allowed"
    });
    const structuredContent = asStructuredContent(value);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
      structuredContent
    };
  } catch (error) {
    await dependencies.audit.record(request, {
      action,
      ...(target === undefined ? {} : { target }),
      outcome: "failed"
    });
    return {
      isError: true,
      content: [{ type: "text" as const, text: safeToolError(error) }]
    };
  }
}

function asStructuredContent(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return { value };
}

function safeToolError(error: unknown): string {
  if (
    error instanceof LichessApiError ||
    error instanceof LichessNotConnectedError ||
    error instanceof LichessOAuthError ||
    error instanceof TypeError
  ) {
    return error.message;
  }
  return "The Lichess operation failed";
}
