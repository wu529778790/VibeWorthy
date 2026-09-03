// Product Hunt 源（管道 A 的 Web 半边补充，出海线）：官方 Atom feed（https://www.producthunt.com/feed），零 key。
// feed 为最新 50 条 launch，含标题/一句话/发布时间/作者；无票数（票数要走 GraphQL token，暂不申请）。
// 24h 窗口过滤后即为「今日新 launch」，与 Show HN 互补（PH 偏消费级，HN 偏开发者向）。
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const FEED_URL = "https://www.producthunt.com/feed";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 VibeWorthyBot/0.1 (validation run)";

const decodeEntities = (s) => String(s ?? "")
  .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'")
  .replaceAll("&amp;", "&"); // &amp; 必须最后解

const stripTags = (s) => decodeEntities(String(s ?? "")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

async function fetchText(url, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (res.status === 429 || res.status >= 500) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 15_000)); continue; }
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } catch (err) {
      if (attempt < retries) { await new Promise((r) => setTimeout(r, 10_000)); continue; }
      throw err;
    }
  }
}

function parseFeed(xml) {
  const entries = xml.split("<entry>").slice(1);
  const out = [];
  for (const chunk of entries) {
    const id = chunk.match(/<id>[^<]*Post\/(\d+)</)?.[1] ?? null;
    const title = stripTags(chunk.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
    const link = chunk.match(/rel="alternate"[^>]*href="([^"]+)"/)?.[1] ?? null;
    const published = chunk.match(/<published>([^<]+)<\/published>/)?.[1] ?? null;
    const author = chunk.match(/<author>\s*<name>([^<]*)<\/name>/)?.[1] ?? null;
    // content 是双重转义的 HTML，第一段 <p> 即 tagline
    const contentHtml = decodeEntities(chunk.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1] ?? "");
    const tagline = stripTags(contentHtml.match(/<p>([\s\S]*?)<\/p>/)?.[1] ?? "");
    if (!id || !title || !link) continue;
    out.push({ id, name: title, tagline: tagline || null, url: link, author, published });
  }
  return out;
}

export async function runProductHunt(dataRoot, today, { hours = 24 } = {}) {
  const since = Date.now() - hours * 3_600_000;
  const all = parseFeed(await fetchText(FEED_URL));
  if (!all.length) throw new Error("Product Hunt feed 解析到 0 条（feed 结构可能变了）");
  const items = all
    .filter((h) => h.published && new Date(h.published).getTime() >= since)
    .sort((a, b) => new Date(b.published) - new Date(a.published));

  await writeFile(join(dataRoot, today, "producthunt.json"), JSON.stringify({
    fetched_at: new Date().toISOString(),
    window_hours: hours,
    scanned: all.length,
    items,
  }, null, 1));
  return { items, scanned: all.length };
}
