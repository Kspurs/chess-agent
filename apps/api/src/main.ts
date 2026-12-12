import { createConfiguredApi, readServerConfig } from "./server.js";

const config = readServerConfig();
const app = await createConfiguredApi(config);
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => { void app.close(); });
}
await app.listen({ host: config.host, port: config.port });

