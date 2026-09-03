// Hacker News「Show HN」源（管道 A 的 Web 半边）。
// 用 HN 官方搜索服务（Algolia）：按 created_at 时间窗口过滤，免翻页、无需认证。
// Firebase API 按ID拉取无法按时间窗口查，这里选 Algolia（同为 HN 官方，见 github.com/HackerNews/API）。
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Algolia 无硬性限速，单请求足够；失败重试与 App Store 客户端同风格但独立（单源挂掉不影响整体）
async function fetchJson(url, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "VibeWorthyBot/0.1 (validation run)" } });
      if (res.status === 429 || res.status >= 500) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 15_000)); continue; }
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.json();
    } catch (err) {
      if (attempt < retries) { await new Promise((r) => setTimeout(r, 10_000)); continue; }
      throw err;
    }
  }
}

export async function runShowHn(dataRoot, today, {
  hours = 24,        // 时间窗口：最近 24h 新发布
  minPoints = 3,     // 过滤零互动噪音；Show HN 冷启动少，3 分已是有效关注
  limit = 30,
} = {}) {
  const since = Math.floor((Date.now() - hours * 3_600_000) / 1000);
  const j = await fetchJson(
    `https://hn.algolia.com/api/v1/search_by_date?tags=show_hn&numericFilters=created_at_i>${since}&hitsPerPage=200`,
  );
  const hits = (j?.hits ?? [])
    .filter((h) => (h.points ?? 0) >= minPoints)
    .sort((a, b) => (b.points ?? 0) - (a.points ?? 0))
    .slice(0, limit)
    .map((h) => ({
      id: h.objectID,
      name: h.title ?? null,
      url: h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`, // 无外链的 Show HN 以讨论帖为准
      hn_url: `https://news.ycombinator.com/item?id=${h.objectID}`,
      author: h.author ?? null,
      points: h.points ?? 0,
      comments: h.num_comments ?? 0,
      created_at: h.created_at ?? null,
      source: "show_hn",
    }));

  const dataDir = join(dataRoot, today);
  await writeFile(join(dataDir, "show-hn.json"), JSON.stringify({
    window_hours: hours,
    min_points: minPoints,
    scanned: j?.nbHits ?? null,
    items: hits,
  }, null, 1));
  return { items: hits, scanned: j?.nbHits ?? null };
}
