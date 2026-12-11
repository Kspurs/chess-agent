import { McpServer } from "@modelcontextprotocol/server";
import type { LichessOAuthCoordinator } from "../auth/lichess-oauth.js";
import type { LichessClient } from "../lichess/client.js";
import type { AuditService } from "../security/audit.js";
import { registerTools } from "./tools/index.js";

export interface McpServerDependencies {
  readonly lichess: LichessClient;
  readonly oauth: LichessOAuthCoordinator;
  readonly audit: AuditService;
}

export function createLichessMcpServer(dependencies: McpServerDependencies): McpServer {
  const server = new McpServer({
    name: "lichess-mcp",
    title: "Lichess MCP",
    version: "0.1.0"
  });
  registerTools(server, dependencies);
  return server;
}
