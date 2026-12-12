import { timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import Fastify from "fastify";

export type State = "up" | "down" | "unknown" | "unconfigured";
export interface Probe {
  id: string;
  name: string;
  detail: string;
  viaApi?: boolean;
  check(signal: AbortSignal): Promise<State>;
}
interface Sample {
  state: State;
  checkedAt: string;
  latencyMs: number | null;
}
const historyLimit = 60;

async function measure(probe: Probe, timeoutMs: number): Promise<Sample> {
  const start = performance.now();
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let state: State;
  try {
    state = await Promise.race([
      new Promise<State>((resolve) => {
        timer = setTimeout(() => { resolve(probe.viaApi ? "unknown" : "down"); controller.abort(); }, timeoutMs);
      }),
      probe.check(controller.signal)
    ]);
  } catch {
    state = "down";
  } finally {
    clearTimeout(timer);
  }
  return {
    state, checkedAt: new Date().toISOString(),
    latencyMs: state === "up" ? Math.round(performance.now() - start) : null
  };
}

function validSample(value: unknown): value is Sample {
  if (!value || typeof value !== "object") return false;
  const sample = value as Sample;
  return ["up", "down", "unknown", "unconfigured"].includes(sample.state)
    && typeof sample.checkedAt === "string" && Number.isFinite(Date.parse(sample.checkedAt))
    && (sample.latencyMs === null || Number.isFinite(sample.latencyMs));
}

export class Monitor {
  private readonly history = new Map<string, Sample[]>();
  private lastRun = 0;
  private saving = true;

  constructor(private readonly probes: Probe[], readonly intervalSeconds: number,
    private readonly directory: string, private readonly timeoutMs = 4000) {
    if (!Number.isInteger(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 3600) {
      throw new Error("MONITOR_INTERVAL_SECONDS must be an integer between 5 and 3600");
    }
  }

  async restore() {
    try {
      const data = JSON.parse(await readFile(join(this.directory, "history.json"), "utf8"));
      for (const { id } of this.probes) {
        const samples: unknown = data[id];
        if (Array.isArray(samples)) this.history.set(id, samples.filter(validSample).slice(-historyLimit));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Monitor history unavailable");
    }
  }

  async sample() {
    const values = await Promise.all(this.probes.map((probe) => measure(probe, this.timeoutMs)));
    this.probes.forEach(({ id }, index) => {
      this.history.set(id, [...(this.history.get(id) ?? []), values[index]!].slice(-historyLimit));
    });
    this.lastRun = Date.now();
    try {
      await mkdir(this.directory, { recursive: true });
      const path = join(this.directory, "history.json");
      await writeFile(path + ".tmp", JSON.stringify(Object.fromEntries(this.history)), { mode: 0o600 });
      await rename(path + ".tmp", path);
      this.saving = true;
    } catch {
      this.saving = false;
      console.warn("Could not persist monitor history");
    }
  }

  snapshot() {
    const stale = !this.lastRun || Date.now() - this.lastRun > this.intervalSeconds * 2000 + this.timeoutMs;
    const services = this.probes.map(({ id, name, detail }) => {
      const history = this.history.get(id) ?? [];
      const latest = history.at(-1);
      const measured = history.filter(({ state }) => state === "up" || state === "down");
      const successes = measured.filter(({ state }) => state === "up").length;
      return {
        id, name, detail, state: stale ? "unknown" : latest?.state ?? "unknown",
        checkedAt: latest?.checkedAt ?? null, latencyMs: stale ? null : latest?.latencyMs ?? null,
        availabilityPercent: measured.length && latest?.state !== "unconfigured" ? Math.round(10000 * successes / measured.length) / 100 : null,
        history
      };
    });
    return {
      checkedAt: this.lastRun ? new Date(this.lastRun).toISOString() : null,
      intervalSeconds: this.intervalSeconds, historyLimit, stale, historyWritable: this.saving, services
    };
  }
}

export async function createMonitorApi(monitor: Monitor, token: string) {
  if (token.trim().length < 32) throw new Error("Set a strong MONITOR_TOKEN of at least 32 characters");
  const expected = Buffer.from("Bearer " + token);
  const app = Fastify({ logger: false });
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
  });
  app.get("/health", async (_request, reply) => {
    if (monitor.snapshot().stale) return reply.code(503).send({ status: "pending" });
    return { status: "ok" };
  });
  app.get("/v1/system/status", async (request, reply) => {
    const header = Buffer.from(request.headers.authorization ?? "");
    if (header.length !== expected.length || !timingSafeEqual(header, expected)) {
      return reply.header("WWW-Authenticate", "Bearer").code(401).send({ error: "Unauthorized" });
    }
    return monitor.snapshot();
  });
  for (const [route, file, type] of [
    ["/status", "status.html", "text/html"],
    ["/status/", "status.html", "text/html"],
    ["/status/app.js", "status.js", "text/javascript"],
    ["/status/app.css", "status.css", "text/css"]
  ] as const) {
    const asset = await readFile(new URL("../../public/" + file, import.meta.url));
    app.get(route, async (_request, reply) => reply.type(type + "; charset=utf-8").send(asset));
  }
  return app;
}
