// 微信小游戏榜单源（管道 E）：腾讯应用宝官方网页版微信小游戏榜（SSR，__NEXT_DATA__ 内嵌 JSON）。
// 畅销榜 = 收入排名代理（官方只出名次不出流水，口径归「估算」档）；新游榜 = 小游戏新面孔。
// robots.txt 未禁 /wechat-game/* 路径；每日 2 个请求。抖音侧无官方公开收入榜（见 wxyx-douyin.mjs）。
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const BASE = "https://sj.qq.com/wechat-game";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 VibeWorthyBot/0.1 (validation run)";
const RISE_DELTA = 5; // 畅销榜单日跃升 ≥5 名视为显著收入上升信号

// 应用宝详情页（榜单页自身就链接到 /appdetail/<wx appid>）
const gameUrl = (pkg) => `https://sj.qq.com/appdetail/${pkg}`;

const slim = (it, rank) => ({
  rank,
  pkg_name: it.pkg_name ?? null, // 微信小游戏 AppID（wx 开头），后续克隆检测 v2 对齐用
  name: it.name ?? null,
  developer: it.developer || null,
  icon: it.icon ?? null,
  url: it.pkg_name ? gameUrl(it.pkg_name) : null,
});

async function fetchHtml(url, { retries = 2 } = {}) {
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

// 从 SSR 页面的 __NEXT_DATA__ 抽榜单数组（props.pageProps.dynamicCardResponse.data.components[*].data.itemData）
function parseRank(html) {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("应用宝页面无 __NEXT_DATA__（结构可能变了）");
  const d = JSON.parse(m[1]);
  const comps = d?.props?.pageProps?.dynamicCardResponse?.data?.components ?? [];
  const items = comps.flatMap((c) => c?.data?.itemData ?? []);
  return items
    .map((it, i) => slim(it, i + 1))
    .filter((g) => g.name && g.pkg_name);
}

async function findPrevSnapshot(dataRoot, today) {
  const dirs = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name) && d.name < today)
    .map((d) => d.name)
    .sort();
  for (const dir of dirs.reverse()) {
    try { return JSON.parse(await readFile(join(dataRoot, dir, "wxyx.json"), "utf8")); }
    catch { /* 该日无快照则继续回溯 */ }
  }
  return null;
}

export async function runWxyx(dataRoot, today) {
  const [bestsellRaw, newGamesRaw] = await Promise.all([
    fetchHtml(`${BASE}/best-sell-game-rank`),
    fetchHtml(`${BASE}/new-game-rank`),
  ]);
  const bestsell = parseRank(bestsellRaw);
  const new_games = parseRank(newGamesRaw);
  if (!bestsell.length) throw new Error("应用宝畅销榜解析到 0 条（页面结构可能变了）");

  // 与上一快照 diff：畅销榜排名变动/新进榜；新游榜新面孔
  const prev = await findPrevSnapshot(dataRoot, today);
  const prevBest = new Map((prev?.bestsell ?? []).map((g) => [g.pkg_name, g]));
  const prevNew = new Set((prev?.new_games ?? []).map((g) => g.pkg_name));

  let newInBest = 0;
  let maxRise = 0;
  for (const g of bestsell) {
    const p = prevBest.get(g.pkg_name);
    if (!p) {
      g.is_new = true;
      g.prev_rank = null;
      g.rank_delta = null;
      newInBest++;
    } else {
      g.is_new = false;
      g.prev_rank = p.rank;
      g.rank_delta = p.rank - g.rank; // >0 = 上升
      if (g.rank_delta > maxRise) maxRise = g.rank_delta;
    }
  }
  for (const g of new_games) g.is_new = !prevNew.has(g.pkg_name);

  const risers = bestsell.filter((g) => !g.is_new && (g.rank_delta ?? 0) >= RISE_DELTA);
  const signals = {
    new_in_bestsell: bestsell.filter((g) => g.is_new),
    risers, // 单日跃升 ≥5 名
    new_games_faces: new_games.filter((g) => g.is_new),
  };

  const payload = {
    fetched_at: new Date().toISOString(),
    compared_against: prev?.fetched_at ?? null,
    source: "tencent-yyb-official", // 腾讯应用宝官方榜单页（微信小游戏畅销榜/新游榜）
    caliber: "revenue-rank-proxy", // 收入排名代理：只出名次无流水金额（估算档）
    rise_delta_threshold: RISE_DELTA,
    bestsell,
    new_games,
    signals,
  };
  await writeFile(join(dataRoot, today, "wxyx.json"), JSON.stringify(payload, null, 1));
  // 返回值同时带统计数字与完整数组：报告（writeReport）与 RSS 都直接消费返回值
  return {
    bestsell,
    new_games,
    signals,
    bestsell_count: bestsell.length,
    new_games_count: new_games.length,
    new_in_bestsell: signals.new_in_bestsell.length,
    risers: signals.risers.length,
    max_rise: maxRise,
    new_games_faces: signals.new_games_faces,
    compared_against: payload.compared_against,
  };
}
