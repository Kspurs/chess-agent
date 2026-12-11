import { createApplication } from "./app.js";
import { loadConfig } from "./config.js";

async function main(): Promise<void> {
  const application = createApplication(loadConfig());
  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await application.stop();
  };
  process.once("SIGINT", () => { void stop(); });
  process.once("SIGTERM", () => { void stop(); });
  await application.start();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
