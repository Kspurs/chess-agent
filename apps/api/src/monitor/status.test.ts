import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMonitorApi, Monitor, type Probe, type State } from "./status.js";
import { modelReady } from "./probes.js";
import { readServerConfig } from "../server.js";

let dir: string;
const token = "a".repeat(64);
const probe = (check: Probe["check"]): Probe => ({ id: "api", name: "API", detail: "Health", check });

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "chess-monitor-")); });
afterEach(async () => { vi.restoreAllMocks(); await rm(dir, { recursive: true, force: true }); });

it("protects cached status, keeps the dashboard public and never forwards errors", async () => {
  const check = vi.fn(async () => { throw new Error("private connection details"); });
  const monitor = new Monitor([probe(check)], 30, dir);
  const app = await createMonitorApi(monitor, token);
  const url = "/v1/system/status";
  try {
    expect((await app.inject("/health")).statusCode).toBe(503);
    await monitor.sample();
    expect((await app.inject("/health")).statusCode).toBe(200);
    for (const asset of ["/status", "/status/", "/status/app.js", "/status/app.css"]) {
      const response = await app.inject(asset);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain(token);
    }
    expect((await app.inject(url + "?token=" + token)).statusCode).toBe(401);
    expect((await app.inject({ url, headers: { authorization: "Bearer " + "b".repeat(64) } })).statusCode).toBe(401);
    const result = await app.inject({ url, headers: { authorization: "Bearer " + token } });
    expect(result.statusCode).toBe(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.body).not.toContain("private");
    expect(result.json().services[0]).toMatchObject({ state: "down", availabilityPercent: 0 });
    expect(check).toHaveBeenCalledTimes(1);
  } finally { await app.close(); }
});

it("restores only the last 60 samples and excludes unconfigured or unknown ones from availability", async () => {
  let state: State = "up";
  const probes = [probe(async () => state)];
  const monitor = new Monitor(probes, 30, dir);
  await monitor.sample();
  state = "unknown";
  for (let i = 0; i < 57; i++) await monitor.sample();
  state = "up";
  await monitor.sample();
  state = "unconfigured";
  await monitor.sample();
  const next = new Monitor(probes, 30, dir);
  await next.restore();
  expect(next.snapshot().stale).toBe(true);
  state = "down";
  await next.sample();
  expect(next.snapshot().services[0]).toMatchObject({ state, availabilityPercent: 50 });
  expect(next.snapshot().services[0]?.history).toHaveLength(60);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 90000);
  expect(next.snapshot().services[0]?.state).toBe("unknown");
});

it("bounds a hung probe without losing the other samples", async () => {
  const hung = probe(() => new Promise(() => {}));
  const monitor = new Monitor([hung, { ...probe(async () => "up"), id: "db" },
    { ...hung, id: "engine", viaApi: true }], 5, dir, 15);
  await monitor.sample();
  expect(monitor.snapshot().services.map((s) => s.state)).toEqual(["down", "up", "unknown"]);
});

it("checks the configured model by name without completions or redirects", async () => {
  const config = readServerConfig({
    APP_TOKEN: "app", APP_USER_ID: "user", LICHESS_CLIENT_ID: "chess",
    LICHESS_REDIRECT_URI: "https://example.org", STOCKFISH_PATH: "/bin/stockfish",
    CREDENTIAL_ENCRYPTION_KEY_BASE64: Buffer.alloc(32).toString("base64")
  });
  const catalog = vi.fn(async () => Response.json({ models: [{ name: config.modelName }] }));
  expect(await modelReady(config, catalog)).toBe(true);
  expect(catalog).toHaveBeenCalledWith(config.modelBaseUrl + "/api/tags", expect.objectContaining({ redirect: "error", headers: {} }));
  expect(await modelReady({ ...config, modelName: "missing" }, catalog)).toBe(false);
});
