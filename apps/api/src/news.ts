const sources = [
  { name: "FIDE", url: "https://www.fide.com/feed/", host: "www.fide.com", entry: "item", date: "pubDate", link: "link" },
  { name: "Lichess", url: "https://lichess.org/@/Lichess/blog.atom", host: "lichess.org", entry: "entry", date: "published", link: "id" }
] as const;

function parseNewsFeed(xml: string, source: (typeof sources)[number]) {
  const entries = xml.matchAll(new RegExp(`<${source.entry}\\b[^>]*>([\\s\\S]*?)</${source.entry}>`, "g"));
  return Array.from(entries).flatMap(([, entry]) => {
    const title = field(entry ?? "", "title");
    const rawLink = field(entry ?? "", source.link);
    const date = Date.parse(field(entry ?? "", source.date));
    if (!title || !Number.isFinite(date)) return [];
    try {
      const url = new URL(rawLink);
      if (url.protocol !== "https:" || url.hostname !== source.host || url.username || url.password) return [];
      return [{ title, url: url.href, source: source.name, publishedAt: new Date(date).toISOString() }];
    } catch {
      return [];
    }
  });
}

function field(entry: string, name: string): string {
  const raw = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(entry)?.[1] ?? "";
  const entities: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
  return raw.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1")
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity: string, code: string) => {
      if (!code.startsWith("#")) return entities[code] ?? entity;
      const point = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }).trim();
}

export function createNewsReader(fetcher = fetch) {
  const feeds = sources.map((source) => {
    let cache: { items: ReturnType<typeof parseNewsFeed>; updatedAt: number } | undefined;
    let pending: Promise<void> | undefined;
    let retryAt = 0;
    return async () => {
      const now = Date.now();
      if (!pending && now >= retryAt && (!cache || now - cache.updatedAt >= 300_000)) {
        pending = Promise.resolve().then(async () => {
          try {
            const response = await fetcher(source.url, { signal: AbortSignal.timeout(6_000) });
            if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}`);
            const items = parseNewsFeed(await response.text(), source);
            if (!items.length) throw new Error("No readable feed entries");
            cache = { items, updatedAt: Date.now() };
            retryAt = 0;
          } catch {
            retryAt = Date.now() + 30_000;
          } finally {
            pending = undefined;
          }
        });
      }
      await pending;
      return { source: source.name, items: cache?.items ?? [], stale: retryAt > 0 };
    };
  });

  return async () => {
    const feedResults = await Promise.all(feeds.map((read) => read()));
    const entries = feedResults.flatMap(({ items }) => items);
    const items = [...new Map(entries.map((item) => [item.url, item])).values()]
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    return { items, unavailableSources: feedResults.filter(({ stale }) => stale).map(({ source }) => source) };
  };
}
