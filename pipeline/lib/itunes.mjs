// iTunes Search/RSS API 客户端：全局限速（官方建议 ~20 req/min）+ 重试。
const MIN_GAP_MS = Number(process.env.ITUNES_GAP_MS || 3100);
let lastAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchJson(url, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const wait = lastAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastAt = Date.now();
    let res;
    try {
      res = await fetch(url, { headers: { "User-Agent": "VibeWorthyBot/0.1 (validation run)" } });
    } catch (err) {
      if (attempt < retries) { await sleep(10_000); continue; }
      throw err;
    }
    if (res.status === 403 || res.status >= 500) {
      if (attempt < retries) { await sleep(15_000); continue; }
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.json();
  }
}

const entriesOf = (j) => {
  const e = j?.feed?.entry;
  if (Array.isArray(e)) return e;
  return e ? [e] : [];
};

export function parseEntry(e, { rank = null } = {}) {
  return {
    id: e?.id?.attributes?.["im:id"] ?? null,
    bundleId: e?.id?.attributes?.["im:bundleId"] ?? null,
    name: e?.["im:name"]?.label ?? null,
    developer: e?.["im:artist"]?.label ?? null,
    releaseDate: e?.["im:releaseDate"]?.label ?? null, // ISO，如 2026-07-03T00:00:00-07:00
    category: e?.category?.attributes?.label ?? null,
    category_id: e?.category?.attributes?.["im:id"] ?? null, // 全区统一，6014=游戏
    price: e?.["im:price"]?.attributes?.label ?? null,
    url: e?.link?.attributes?.href ?? null,
    ...(rank !== null ? { rank } : {}),
  };
}

// 官方分类体系里“游戏”的统一分类 ID（跨区域一致）
export const GAME_GENRE_ID = "6014";
export const isGameGenre = (categoryId) => (categoryId == null ? null : Number(categoryId) === Number(GAME_GENRE_ID));

// 榜单快照（畅销/付费/免费）。注：newapplications 新上架 RSS 已于 2026-09 实测失效（全区内容卡死在 7 月初），
// “新 App”信号改由榜单新面孔 + 上架天数推导，见 run-charts.mjs。
export async function fetchChart(cc, kind, limit = 200) {
  // kind: topgrossingapplications | toppaidapplications
  const j = await fetchJson(`https://itunes.apple.com/${cc}/rss/${kind}/limit=${limit}/json`);
  return entriesOf(j).map((e, i) => parseEntry(e, { rank: i + 1 }));
}

// Apple 新版官方榜单：每条自带 releaseDate（免历史快照直接算上架天数）；
// 最多 100 条，无 top-grossing，无分类。限速沿用全局限速器。
export async function fetchChartWithDates(cc, kind, limit = 100) {
  const j = await fetchJson(`https://rss.applemarketingtools.com/api/v2/${cc}/apps/${kind}/${limit}/apps.json`);
  return (j?.feed?.results ?? []).map((r, i) => ({
    id: String(r.id),
    name: r.name ?? null,
    developer: r.artistName ?? null,
    releaseDate: r.releaseDate ?? null,
    url: r.url ?? null,
    rank: i + 1,
  }));
}

// 精确查询：区域无上架时 resultCount = 0（管道 C 的核心信号）
export async function lookup(id, cc) {
  const j = await fetchJson(`https://itunes.apple.com/lookup?id=${id}&country=${cc}`);
  return j?.results?.[0] ?? null;
}

// 独立开发者识别：名下 App 数量（1-2 个大概率是 indie）
export async function searchDeveloperApps(name, cc = "us") {
  const term = encodeURIComponent(name);
  const j = await fetchJson(
    `https://itunes.apple.com/search?term=${term}&country=${cc}&entity=software&attribute=softwareDeveloper&limit=50`,
  );
  return {
    count: j?.resultCount ?? 0,
    ids: (j?.results ?? []).map((r) => r.trackId),
  };
}

// 关键词搜索某区域 App Store（克隆检测 v1：拿国区同品类结果做“疑似同类”比对）
export async function searchApps(term, cc, limit = 25) {
  const j = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&country=${cc}&entity=software&limit=${limit}`,
  );
  return (j?.results ?? []).map((r) => ({
    id: String(r.trackId),
    name: r.trackName ?? null,
    developer: r.artistName ?? null,
    releaseDate: r.releaseDate ?? null,
    genre: r.primaryGenreName ?? null,
    genre_id: r.primaryGenreId != null ? String(r.primaryGenreId) : null,
    url: r.trackViewUrl ?? null,
  }));
}

export function daysSince(isoDate) {
  if (!isoDate) return null;
  const then = new Date(isoDate).getTime();
  if (Number.isNaN(then)) return null;
  // 预售/时区原因 releaseDate 可能晚于当前时刻，钳为 0（刚上架）
  return Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
}
