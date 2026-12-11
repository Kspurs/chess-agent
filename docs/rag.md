# Local RAG design

The chess agent uses a local file-backed retrieval layer to ground the model with
project-specific knowledge. Retrieval is not a replacement for tools: Lichess,
legal move validation, Stockfish, and review jobs remain authoritative.

## Runtime flow

1. The user sends a message.
2. The API retrieves the top local snippets from configured corpus directories.
3. The agent runtime appends those snippets to the trusted system prompt.
4. The model still uses typed tools for external state and chess actions.

## Configuration

```bash
RAG_ENABLED=true
RAG_CORPUS_DIRS=rag/corpus,docs,prompts,training/data/samples
RAG_TOP_K=4
```

If `RAG_CORPUS_DIRS` is omitted, the API uses those same local defaults.

## Current retriever

The first retriever is deterministic lexical ranking with BM25-style scoring.
This is intentionally simple, offline, and testable. It can later be replaced by
a vector index without changing the agent runtime contract.

## Good corpus candidates

- unsupported variant behavior;
- tool-routing examples;
- review explanation examples grounded by Stockfish output;
- opening and tactical principles;
- fair-play refusal examples;
- successful user review sessions and puzzle lessons.
