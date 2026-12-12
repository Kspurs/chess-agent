import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildMiniProgram } from "../scripts/build-miniprogram.mjs";

describe("mini program device build", () => {
  it("isolates device settings from the local developer project", async () => {
    const temp = await mkdtemp(join(tmpdir(), "chess-mini-"));
    try {
      const path = await buildMiniProgram("api.chess.example", "wx1234567890abcdef", temp);
      const read = (name) => readFile(join(path, name), "utf8");
      expect(await read("config.js")).toContain("https://api.chess.example");
      expect(JSON.parse(await read("project.config.json"))).toMatchObject({
        appid: "wx1234567890abcdef", setting: { urlCheck: true }
      });
      expect(await read("pages/review/index.js")).toContain("variationStep");
      await expect(read("project.private.config.json")).rejects.toMatchObject({ code: "ENOENT" });
      for (const bad of ["", "localhost", "127.0.0.1", "http://example.com", "example.com/api", "host:1234"]) {
        await expect(buildMiniProgram(bad, undefined, temp)).rejects.toThrow("API_DOMAIN");
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});
