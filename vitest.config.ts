import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: { reporter: ["text", "html"] },
    include: ["{apps,packages,services,evaluations}/**/*.test.{ts,mjs}"]
  }
});

