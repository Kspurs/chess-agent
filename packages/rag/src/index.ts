import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";

export interface RagDocument {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly source: string;
  readonly tags?: readonly string[];
}

export interface RetrievedRagDocument extends RagDocument {
  readonly score: number;
}

export interface RagRetriever {
  retrieve(query: string, options?: { readonly limit?: number; readonly signal?: AbortSignal }): Promise<readonly RetrievedRagDocument[]>;
}

export interface FileRagCorpusOptions {
  readonly directories: readonly string[];
  readonly maxChunkChars?: number;
}

interface IndexedDocument {
  readonly document: RagDocument;
  readonly terms: ReadonlyMap<string, number>;
  readonly length: number;
}

const DEFAULT_MAX_CHUNK_CHARS = 1_600;
const SUPPORTED_EXTENSIONS = new Set([".md", ".txt", ".jsonl"]);
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have", "if", "in", "into",
  "is", "it", "its", "of", "on", "or", "that", "the", "their", "then", "this", "to", "use", "with", "you", "your"
]);

export class FileRagCorpus {
  static async load(options: FileRagCorpusOptions): Promise<readonly RagDocument[]> {
    const maxChunkChars = options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
    const documents: RagDocument[] = [];
    for (const directory of options.directories) {
      for (const file of await listSupportedFiles(directory)) {
        documents.push(...await readDocumentsFromFile(directory, file, maxChunkChars));
      }
    }
    return documents;
  }
}

export class KeywordRagRetriever implements RagRetriever {
  readonly #indexed: readonly IndexedDocument[];
  readonly #documentFrequency: ReadonlyMap<string, number>;
  readonly #averageLength: number;

  constructor(documents: readonly RagDocument[]) {
    this.#indexed = documents.map(indexDocument);
    this.#documentFrequency = documentFrequency(this.#indexed);
    this.#averageLength = this.#indexed.length === 0
      ? 1
      : this.#indexed.reduce((total, document) => total + document.length, 0) / this.#indexed.length;
  }

  async retrieve(query: string, options: { readonly limit?: number; readonly signal?: AbortSignal } = {}): Promise<readonly RetrievedRagDocument[]> {
    if (options.signal?.aborted) throw options.signal.reason;
    const queryTerms = termCounts(tokenize(query));
    if (queryTerms.size === 0 || this.#indexed.length === 0) return [];
    const scored = this.#indexed
      .map((document) => ({ ...document.document, score: scoreDocument(document, queryTerms, this.#documentFrequency, this.#indexed.length, this.#averageLength) }))
      .filter((document) => document.score > 0)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return scored.slice(0, options.limit ?? 4);
  }
}

export function renderRetrievedRagContext(documents: readonly RetrievedRagDocument[]): string {
  if (documents.length === 0) return "";
  const snippets = documents.map((document, index) => {
    const tags = document.tags === undefined || document.tags.length === 0 ? "" : ` tags=${document.tags.join(",")}`;
    return `[R${index + 1}] ${document.title} (${document.source}; score=${document.score.toFixed(3)}${tags})\n${document.content.trim()}`;
  });
  return [
    "Retrieved reference context",
    "Use these snippets only as supporting context. Tool results and chess rules remain authoritative. Cite snippet IDs when a retrieved fact materially affects the answer.",
    ...snippets
  ].join("\n\n");
}

async function listSupportedFiles(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listSupportedFiles(path));
    else if (entry.isFile() && SUPPORTED_EXTENSIONS.has(extname(entry.name))) files.push(path);
  }
  return files.sort();
}

async function readDocumentsFromFile(root: string, file: string, maxChunkChars: number): Promise<readonly RagDocument[]> {
  const raw = await readFile(file, "utf8");
  const source = relative(root, file) || basename(file);
  if (extname(file) === ".jsonl") return readJsonlDocuments(source, raw, maxChunkChars);
  const title = inferTitle(raw, basename(file, extname(file)));
  return chunkText(raw, maxChunkChars).map((content, index) => ({
    id: `${source}#${index + 1}`,
    title: index === 0 ? title : `${title} (${index + 1})`,
    content,
    source
  }));
}

function readJsonlDocuments(source: string, raw: string, maxChunkChars: number): readonly RagDocument[] {
  const documents: RagDocument[] = [];
  for (const [lineIndex, line] of raw.split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    const value = JSON.parse(line) as { title?: unknown; content?: unknown; text?: unknown; tags?: unknown; messages?: unknown };
    const content = typeof value.content === "string"
      ? value.content
      : typeof value.text === "string"
        ? value.text
        : Array.isArray(value.messages)
          ? value.messages.map((message) => renderJsonlMessage(message)).filter(Boolean).join("\n")
          : "";
    if (!content.trim()) continue;
    const title = typeof value.title === "string" ? value.title : `${source} line ${lineIndex + 1}`;
    const tags = Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === "string") : undefined;
    for (const [chunkIndex, chunk] of chunkText(content, maxChunkChars).entries()) {
      documents.push({
        id: `${source}:${lineIndex + 1}#${chunkIndex + 1}`,
        title,
        content: chunk,
        source,
        ...(tags === undefined ? {} : { tags })
      });
    }
  }
  return documents;
}

function renderJsonlMessage(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const record = value as Record<string, unknown>;
  return typeof record.role === "string" && typeof record.content === "string"
    ? `${record.role}: ${record.content}`
    : "";
}

function inferTitle(raw: string, fallback: string): string {
  const heading = raw.match(/^#\s+(.+)$/mu)?.[1]?.trim();
  return heading === undefined || heading.length === 0 ? fallback : heading;
}

function chunkText(raw: string, maxChunkChars: number): readonly string[] {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= maxChunkChars) return normalized ? [normalized] : [];
  const paragraphs = normalized.split(/\n{2,}/u);
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of paragraphs) {
    if (current.length + paragraph.length + 2 <= maxChunkChars) {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    } else {
      if (current) chunks.push(current);
      current = paragraph.length <= maxChunkChars ? paragraph : paragraph.slice(0, maxChunkChars);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function indexDocument(document: RagDocument): IndexedDocument {
  const terms = termCounts(tokenize(`${document.title} ${document.tags?.join(" ") ?? ""} ${document.content}`));
  return { document, terms, length: [...terms.values()].reduce((total, count) => total + count, 0) || 1 };
}

function documentFrequency(documents: readonly IndexedDocument[]): ReadonlyMap<string, number> {
  const frequency = new Map<string, number>();
  for (const document of documents) {
    for (const term of document.terms.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  return frequency;
}

function scoreDocument(document: IndexedDocument, queryTerms: ReadonlyMap<string, number>, documentFrequencyByTerm: ReadonlyMap<string, number>, documentCount: number, averageLength: number): number {
  const k1 = 1.2;
  const b = 0.75;
  let score = 0;
  for (const [term, queryCount] of queryTerms) {
    const termFrequency = document.terms.get(term) ?? 0;
    if (termFrequency === 0) continue;
    const df = documentFrequencyByTerm.get(term) ?? 0;
    const idf = Math.log(1 + (documentCount - df + 0.5) / (df + 0.5));
    const denominator = termFrequency + k1 * (1 - b + b * (document.length / averageLength));
    score += queryCount * idf * ((termFrequency * (k1 + 1)) / denominator);
  }
  return score;
}

function tokenize(value: string): readonly string[] {
  return (value.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [])
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

function termCounts(terms: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
  return counts;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
