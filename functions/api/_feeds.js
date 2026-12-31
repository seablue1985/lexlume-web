// Free long-form sources (RSS) for AI curation. All verified reachable
// 2026-12-31. Server-side fixed list — clients cannot add feeds.
export const FEEDS = [
  { name: "Aeon", url: "https://aeon.co/feed.rss" },
  { name: "Knowable Magazine", url: "https://knowablemagazine.org/rss" },
  { name: "Hakai Magazine", url: "https://hakaimagazine.com/feed/" },
  { name: "SAPIENS", url: "https://www.sapiens.org/feed/" },
  { name: "Works in Progress", url: "https://www.worksinprogress.news/feed" },
  { name: "Undark", url: "https://undark.org/feed/" },
  { name: "Smithsonian Magazine", url: "https://www.smithsonianmag.com/rss/latest_articles/" },
  { name: "Literary Hub", url: "https://lithub.com/feed/" },
  { name: "MIT Technology Review", url: "https://www.technologyreview.com/feed/" },
  { name: "Ars Technica", url: "https://arstechnica.com/feed/" },
  { name: "Edutopia", url: "https://www.edutopia.org/rss.xml" },
  { name: "Quanta Magazine", url: "https://www.quantamagazine.org/feed/" },
  { name: "Rest of World", url: "https://restofworld.org/feed/latest/" },
  { name: "The Guardian Science", url: "https://www.theguardian.com/science/rss" },
  { name: "The Guardian Books", url: "https://www.theguardian.com/books/rss" },
  { name: "The Guardian Technology", url: "https://www.theguardian.com/technology/rss" },
  { name: "The Guardian Education", url: "https://www.theguardian.com/education/rss" },
  { name: "The Guardian Society", url: "https://www.theguardian.com/society/rss" },
];

const decode = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decode(m[1]) : "";
};

// Parse RSS <item> / Atom <entry> blocks into {title, url, source, snippet}.
export function parseFeed(xml, source, limit = 6) {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];
  const out = [];
  for (const b of blocks) {
    const title = tag(b, "title");
    let url = tag(b, "link");
    if (!url.startsWith("http")) {
      const m = b.match(/<link[^>]+href="([^"]+)"/i);
      url = m ? m[1] : "";
    }
    if (!title || !/^https?:\/\//.test(url)) continue;
    const snippet = (tag(b, "description") || tag(b, "summary") || "").slice(0, 300);
    out.push({ title: title.slice(0, 200), url, source, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

export async function collectCandidates(fetchImpl = fetch) {
  const results = await Promise.allSettled(
    FEEDS.map(async (f) => {
      const res = await fetchImpl(f.url, {
        headers: { "user-agent": "LexlumeReader/1.0 (personal reading app)" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`${f.name} ${res.status}`);
      return parseFeed(await res.text(), f.name);
    }),
  );
  const seen = new Set();
  const all = [];
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const item of r.value) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      all.push(item);
    }
  }
  return all.slice(0, 80);
}
