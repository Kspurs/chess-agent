import { connect } from "node:tls";
import postgres from "postgres";
import { redisClient } from "../redis.js";
import type { ServerConfig } from "../server.js";
import type { Probe, State } from "./status.js";

// The model key stays in the API container. A catalog check never creates a paid completion.
export async function modelReady(config: ServerConfig, fetcher: typeof fetch = fetch): Promise<boolean> {
  const ollama = config.modelProvider === "ollama";
  const openai = config.modelProvider === "openai";
  const base = openai ? "https://api.openai.com/v1" : config.modelBaseUrl.replace(/\/+$/, "");
  const key = openai ? config.openAiApiKey : config.modelApiKey;
  const response = await fetcher(base + (ollama ? "/api/tags" : "/models"), {
    headers: ollama ? {} : { authorization: "Bearer " + key },
    redirect: "error", signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) { await response.body?.cancel(); return false; }
  const body = await response.json() as { models?: { name: string }[]; data?: { id: string }[] };
  if (ollama) return body.models?.some(({ name }) =>
    name === config.modelName || name === config.modelName + ":latest") ?? false;
  return body.data?.some(({ id }) => id === config.modelName) ?? false;
}

export async function wechatReachable(): Promise<boolean> {
  const host = "api.weixin.qq.com";
  return new Promise((resolve) => {
    const socket = connect({ host, servername: host, port: 443 });
    const timer = setTimeout(() => socket.destroy(), 3000);
    socket.once("secureConnect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => { socket.destroy(); resolve(false); });
    socket.once("close", () => { clearTimeout(timer); resolve(false); });
  });
}

function status(ok: boolean): State { return ok ? "up" : "down"; }

export function createProbes(api: string, gateway: string, postgresUrl: string, redisUrl: string) {
  const sql = postgres(postgresUrl, {
    max: 1, connect_timeout: 2, connection: { statement_timeout: 2000, application_name: "chess-monitor" }
  });
  const redis = redisClient(redisUrl);
  const http = (url: string) => async (signal: AbortSignal) => {
    const response = await fetch(url, { signal, redirect: "error" });
    await response.body?.cancel();
    return status(response.ok);
  };
  const internal = (name: string) => async (signal: AbortSignal): Promise<State> => {
    try {
      const response = await fetch(api + "/internal/" + name, { signal, redirect: "error" });
      await response.body?.cancel();
      if (response.status === 204) return "unconfigured";
      if (response.status === 503) return "down";
      return response.status === 200 ? "up" : "unknown";
    } catch {
      // If the API is unreachable it cannot report on its own dependencies.
      return "unknown";
    }
  };
  const probes: Probe[] = [
    { id: "gateway", name: "Caddy", detail: "网关内部监听", check: http(gateway + "/health") },
    { id: "api", name: "Chess API", detail: "后端健康检查", check: http(api + "/health") },
    { id: "postgres", name: "PostgreSQL", detail: "业务数据表查询", check: async () => {
      const rows = await sql`SELECT EXISTS (SELECT 1 FROM chess_state LIMIT 1) FROM chess_schema WHERE version = 1`;
      return status(rows.length === 1);
    } },
    { id: "redis", name: "Redis", detail: "限流服务 · PING", check: async () => status(await redis.ping() === "PONG") },
    { id: "stockfish", name: "Stockfish", detail: "引擎就绪或运行中", viaApi: true, check: internal("stockfish") },
    { id: "model", name: "教练模型", detail: "已配置模型的目录查询", viaApi: true, check: internal("model") },
    { id: "lichess", name: "Lichess", detail: "公开用户状态接口", check: http("https://lichess.org/api/users/status?ids=lichess") },
    { id: "wechat", name: "微信登录网关", detail: "TLS 握手", viaApi: true, check: internal("wechat") }
  ];
  return { probes, async close() { redis.disconnect(); await sql.end({ timeout: 2 }); } };
}
