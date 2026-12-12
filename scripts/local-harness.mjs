#!/usr/bin/env node
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = new URL("..", import.meta.url).pathname;
const apiUrl = process.env.CHESS_AGENT_API_URL ?? "http://127.0.0.1:3000";
const pnpm = process.env.PNPM ?? "pnpm";
const modelBaseUrl = process.env.MODEL_BASE_URL ?? "http://127.0.0.1:11434";
const modelName = process.env.MODEL_NAME ?? "qwen3:4b";
const stockfishPath = process.env.STOCKFISH_PATH ?? "/opt/homebrew/bin/stockfish";
const shouldStartApi = process.env.HARNESS_START_API !== "false";
const shouldBuild = process.env.HARNESS_BUILD !== "false";
const shouldRunAgent = process.env.HARNESS_AGENT_REQUEST !== "false";
const agentPrompt = process.env.HARNESS_AGENT_PROMPT ?? "Why does early castling help protect the king? Reply briefly.";

const children = [];

process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(143);
});

try {
  section("local chess-agent harness");
  if (shouldBuild) await run(pnpm, ["build"], { cwd: root, env: { ...process.env, CI: "true" } });
  await checkRagRetrieval();
  await checkStockfish();
  if (shouldRunAgent) await checkOllama();

  if (!(await health())) {
    if (!shouldStartApi) throw new Error(`API is not healthy at ${apiUrl} and HARNESS_START_API=false`);
    await startApi();
    await waitFor("API health", health, 30_000);
  }

  const cookie = await createLocalSession();
  await checkConnection(cookie);
  await checkProductEndpoints(cookie);
  if (shouldRunAgent) await checkAgentRun(cookie);
  ok("harness completed");
} finally {
  cleanup();
}

async function checkRagRetrieval() {
  const { FileRagCorpus, KeywordRagRetriever } = await import("../packages/rag/dist/index.js");
  const docs = await FileRagCorpus.load({ directories: ["rag/corpus", "docs", "prompts", "training/data/samples"] });
  const hits = await new KeywordRagRetriever(docs).retrieve("review my racingKings game", { limit: 2 });
  assert(hits.length > 0, "RAG returned no hits");
  assert(hits.some((hit) => hit.title.includes("Variant support")), "RAG did not retrieve variant-support context");
  ok(`RAG retrieval: ${docs.length} docs, top hit "${hits[0].title}"`);
}

async function checkStockfish() {
  await access(stockfishPath);
  await new Promise((resolve, reject) => {
    const child = spawn(stockfishPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Stockfish did not answer uciok in time"));
    }, 5_000);
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (output.includes("uciok")) {
        clearTimeout(timer);
        child.kill();
        resolve(undefined);
      }
    });
    child.on("error", reject);
    child.stdin.write("uci\n");
  });
  ok(`Stockfish ready: ${stockfishPath}`);
}

async function checkOllama() {
  const response = await fetch(new URL("/api/tags", modelBaseUrl), { signal: AbortSignal.timeout(5_000) });
  assert(response.ok, `Ollama tags failed: ${response.status}`);
  const body = await response.json();
  const names = Array.isArray(body.models) ? body.models.map((model) => model.name) : [];
  assert(names.some((name) => name === modelName || name === `${modelName}:latest`), `Ollama model ${modelName} is not installed`);
  ok(`Ollama ready: ${modelName}`);
}

async function health() {
  try {
    const response = await fetch(new URL("/health", apiUrl), { signal: AbortSignal.timeout(2_000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function startApi() {
  const child = spawn(process.execPath, ["--env-file=../../infrastructure/.env", "dist/main.js"], {
    cwd: join(root, "apps/api"),
    env: { ...process.env, CI: "true" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  children.push(child);
  child.stdout.on("data", (chunk) => process.stdout.write(prefixLines("[api] ", chunk.toString())));
  child.stderr.on("data", (chunk) => process.stderr.write(prefixLines("[api] ", chunk.toString())));
  child.on("exit", (code) => {
    if (code !== null && code !== 0) console.error(`[api] exited with code ${code}`);
  });
}

async function createLocalSession() {
  const response = await fetch(new URL("/v1/session", apiUrl), {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(10_000)
  });
  assert(response.ok, `browser session failed: ${response.status}`);
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  assert(cookie !== undefined && cookie.length > 0, "browser session did not return a cookie");
  ok("browser session ready");
  return cookie;
}

async function checkConnection(cookie) {
  const response = await fetch(new URL("/v1/connection", apiUrl), {
    headers: { cookie },
    signal: AbortSignal.timeout(10_000)
  });
  assert(response.ok, `connection failed: ${response.status}`);
  const body = await response.json();
  ok(`connection status: ${body.lichessConnected ? body.username ?? "connected" : "not connected"}`);
}

async function checkProductEndpoints(cookie) {
  const catalog = await fetch(new URL("/v1/openings", apiUrl), { signal: AbortSignal.timeout(5_000) });
  assert(catalog.ok && (await catalog.json()).items.length > 0, "opening catalog is unavailable");
  const profile = await fetch(new URL("/v1/puzzles/profile", apiUrl), {
    headers: { cookie },
    signal: AbortSignal.timeout(5_000)
  });
  assert(profile.ok && Number.isFinite((await profile.json()).rating), "puzzle profile is unavailable");
  ok("opening catalog and puzzle profile ready");
}

async function checkAgentRun(cookie) {
  const response = await fetch(new URL("/v1/agent/runs", apiUrl), {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ message: agentPrompt }),
    signal: AbortSignal.timeout(Number(process.env.AGENT_TIMEOUT_MS ?? 300_000) + 30_000)
  });
  assert(response.ok, `agent run failed: ${response.status}`);
  const body = await response.json();
  assert(typeof body.result?.message === "string" && body.result.message.length > 0, "agent returned no message");
  assert(body.result.actions?.length === 0, "coach returned unexpected UI actions");
  ok(`coach answer: steps=${body.result.steps} message="${body.result.message.slice(0, 120).replace(/\s+/g, " ")}"`);
}

async function waitFor(label, fn, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await fn()) {
      ok(`${label} ready`);
      return;
    }
    await delay(500);
  }
  throw new Error(`${label} was not ready after ${timeoutMs}ms`);
}

async function run(command, args, options) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve(undefined) : reject(new Error(`${command} ${args.join(" ")} exited ${code}`)));
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function ok(message) {
  console.log(`✓ ${message}`);
}

function section(message) {
  console.log(`\n## ${message}`);
}

function prefixLines(prefix, text) {
  return text.split(/\n/u).map((line, index, values) => index === values.length - 1 && line === "" ? "" : `${prefix}${line}\n`).join("");
}

function cleanup() {
  for (const child of children) child.kill();
}
