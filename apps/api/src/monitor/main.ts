import { createProbes } from "./probes.js";
import { createMonitorApi, Monitor } from "./status.js";

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error(key + " is required");
  return value;
}

const clients = createProbes(required("API_ORIGIN"), required("GATEWAY_ORIGIN"), required("POSTGRES_URL"), required("REDIS_URL"));
const monitor = new Monitor(clients.probes, Number(process.env.MONITOR_INTERVAL_SECONDS ?? 30), required("HISTORY_DIR"));
const app = await createMonitorApi(monitor, required("MONITOR_TOKEN"));
await monitor.restore();
let current: Promise<void> | undefined;
function sample() {
  if (current) return;
  current = monitor.sample().finally(() => { current = undefined; });
}
await app.listen({ host: process.env.MONITOR_HOST ?? "0.0.0.0", port: 3100 });
sample();
const timer = setInterval(sample, monitor.intervalSeconds * 1000);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    clearInterval(timer);
    await app.close();
    await current;
    await clients.close();
  });
}
