import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { FileRagCorpus, KeywordRagRetriever, renderRetrievedRagContext } from "./index.js";

describe("RAG retrieval", () => {
  it("loads markdown files and retrieves relevant snippets", async () => {
    const directory = await mkdtemp(join(tmpdir(), "chess-agent-rag-"));
    await writeFile(join(directory, "variants.md"), "# Variant handling\n\nReviews do not support racingKings yet. Ask for a standard chess game instead.");
    await writeFile(join(directory, "openings.md"), "# Openings\n\nAfter 1.e4 e5, Nf3 develops a knight and attacks e5.");

    const documents = await FileRagCorpus.load({ directories: [directory] });
    const results = await new KeywordRagRetriever(documents).retrieve("Can you review my racingKings game?", { limit: 1 });

    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe("Variant handling");
    expect(renderRetrievedRagContext(results)).toContain("[R1] Variant handling");
  });

  it("loads chat JSONL seed examples", async () => {
    const directory = await mkdtemp(join(tmpdir(), "chess-agent-rag-jsonl-"));
    await writeFile(join(directory, "examples.jsonl"), JSON.stringify({
      messages: [
        { role: "user", content: "What move should I play in my live game?" },
        { role: "assistant", content: "I can’t suggest moves for a live game." }
      ],
      tags: ["fair-play"]
    }) + "\n");

    const documents = await FileRagCorpus.load({ directories: [directory] });
    const results = await new KeywordRagRetriever(documents).retrieve("live game move advice", { limit: 1 });

    expect(results[0]?.content).toContain("live game");
    expect(results[0]?.tags).toEqual(["fair-play"]);
  });
});
