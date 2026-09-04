// 管道 B：全部热门区域的榜单快照（free/paid/grossing）+ 年轻 App 扫描 + 与上一快照日比对
// 🔥 上架 ≤90 天即上榜 = 最强“刚被市场验证”信号；🆕 上架 ≤30 天的新 App = 管道 A 产出
// 注：newapplications RSS 已失效（2026-09-03 实测全区卡在 7 月初），
// 管道 A 改由“榜单新面孔中上架≤30天的 App”承担——数量少但信号强。
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchChart, fetchChartWithDates, lookup, searchDeveloperApps, daysSince, isGameGenre } from "./lib/itunes.mjs";
import { brandTier } from "./lib/brands.mjs";
import { dedupeApps } from "./lib/dedupe.mjs";
import { REGIONS, REGION_CCS } from "./regions.mjs";

const KINDS = [
  ["topgrossingapplications", "grossing"],
  ["toppaidapplications", "paid"],
  ["topfreeapplications", "free"],
];

async function findPrevSnapshot(dataRoot, today) {
  const dirs = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name) && d.name < today)
    .map((d) => d.name)
    .sort();
  return dirs.at(-1) ?? null;
}

export async function runCharts(dataRoot, today, { indieScanMax = 6, youngScanMax = 8 } = {}) {
  const dataDir = join(dataRoot, today);
  await mkdir(dataDir, { recursive: true });

  const charts = {};
  for (const cc of REGION_CCS) {
    charts[cc] = {};
    for (const [apiKind, key] of KINDS) {
      const list = await fetchChart(cc, apiKind);
      charts[cc][key] = list.map(({ url, price, ...rest }) => rest); // 榜单快照不需要冗余字段
    }
    await writeFile(join(dataDir, `charts-${cc}.json`), JSON.stringify(charts[cc], null, 1));
  }

  // 免历史的“年轻 App”扫描：新版官方榜单每条自带 releaseDate，
  // 当天榜单上 age ≤90 天的 App 直接就是“新 App 被市场买单”的证据，不依赖差集。
  const youngOnCharts = [];
  const pushYoung = (entry) => {
    if (youngOnCharts.some((x) => x.region === entry.region && x.id === entry.id)) return;
    youngOnCharts.push(entry);
  };
  for (const cc of REGION_CCS) {
    const catById = new Map();
    for (const key of KINDS.map(([, k]) => k))
      for (const a of charts[cc][key]) if (a.category) catById.set(a.id, { category: a.category, category_id: a.category_id });

    // 源 A：新版官方榜单（每条自带 ISO releaseDate）。注意它与经典榜仅约四成重合，两源必须都扫。
    for (const key of ["free", "paid"]) {
      let dated;
      try {
        dated = await fetchChartWithDates(cc, key === "free" ? "top-free" : "top-paid");
      } catch { continue; } // 单源失败不影响整体
      for (const d of dated) {
        const age = daysSince(d.releaseDate);
        if (age == null || age > 90) continue;
        const cat = catById.get(d.id) ?? {};
        pushYoung({
          id: d.id, name: d.name, developer: d.developer, url: d.url,
          category: cat.category ?? null,
          category_id: cat.category_id ?? null,
          is_game: isGameGenre(cat.category_id ?? null),
          releaseDate: d.releaseDate, age_days: age,
          brand_new: age <= 30, freshly_verified: true,
          region: cc, chart: key, rank: d.rank,
        });
      }
    }
    // 源 B：经典榜单 RSS（releaseDate 为英文格式，Date 可解析；分类内联，无需兜底查询）。
    // 畅销榜也要扫：上架 ≤90 天冲进畅销榜是最强的赚钱信号，新版 API 没有畅销榜，只有这里有。
    for (const key of ["paid", "free", "grossing"]) {
      for (const a of charts[cc][key]) {
        const age = daysSince(a.releaseDate);
        if (age == null || age > 90) continue;
        pushYoung({
          id: a.id, name: a.name, developer: a.developer, url: null,
          category: a.category ?? null,
          category_id: a.category_id ?? null,
          is_game: isGameGenre(a.category_id ?? null),
          releaseDate: a.releaseDate, age_days: age,
          brand_new: age <= 30, freshly_verified: true,
          region: cc, chart: key, rank: a.rank,
        });
      }
    }
  }
  // 旧榜单没有覆盖到的年轻 App（两源名单约有四成差），用 lookup 补分类。
  // 限额需覆盖全部未知项：94 个年轻 App 时约 40 个未知 ≈ 2 分钟额外请求。
  const unknownCat = youngOnCharts.filter((a) => a.is_game === null).slice(0, 60);
  for (const app of unknownCat) {
    try {
      const full = await lookup(app.id, app.region);
      if (full?.primaryGenreId != null) {
        app.category = full.primaryGenreName ?? app.category;
        app.category_id = String(full.primaryGenreId);
        app.is_game = isGameGenre(app.category_id);
      }
    } catch { /* 单条失败不影响整体 */ }
  }
  // 独立开发者识别：优先最新面孔
  for (const app of youngOnCharts.sort((a, b) => a.age_days - b.age_days).slice(0, youngScanMax)) {
    try {
      const dev = await searchDeveloperApps(app.developer, app.region);
      app.developer_app_count = dev.count;
      app.is_indie = dev.count > 0 && dev.count <= 2;
    } catch {
      app.developer_app_count = null;
      app.is_indie = null;
    }
  }
  youngOnCharts.sort((a, b) => a.age_days - b.age_days);

  // 大厂标注（沃尔玛问题）：知名公司上榜对“抄作业”没有参考价值，报告/前端默认隐藏
  for (const a of youngOnCharts) a.tier = brandTier(a.developer, a.developer_app_count ?? null);

  // 与上一个快照日比对（全部区域）
  const prevDir = await findPrevSnapshot(dataRoot, today);
  const prev = {};
  if (prevDir) {
    for (const cc of REGION_CCS) {
      try {
        prev[cc] = JSON.parse(await readFile(join(dataRoot, prevDir, `charts-${cc}.json`), "utf8"));
      } catch { /* 缺文件则该区无对比 */ }
    }
  }

  const seen = new Set();
  const newEntrants = [];
  for (const cc of REGION_CCS) {
    if (!prev[cc]) continue;
    for (const [, key] of KINDS) {
      const prevIds = new Set((prev[cc]?.[key] ?? []).map((a) => a.id));
      for (const app of charts[cc][key]) {
        if (prevIds.has(app.id) || seen.has(app.id)) continue;
        seen.add(app.id);
        newEntrants.push({ ...app, region: cc, chart: key });
      }
    }
  }

  // 补 releaseDate / 上架天数（每个新面孔 1 次 lookup）
  for (const app of newEntrants.slice(0, 20)) {
    try {
      const full = await lookup(app.id, app.region);
      if (full?.releaseDate) {
        app.releaseDate = full.releaseDate;
        app.age_days = daysSince(full.releaseDate);
        app.freshly_verified = app.age_days !== null && app.age_days <= 90;
        app.brand_new = app.age_days !== null && app.age_days <= 30;
        if (full.primaryGenreId != null) {
          app.category = full.primaryGenreName ?? app.category;
          app.category_id = String(full.primaryGenreId);
          app.is_game = isGameGenre(app.category_id);
        }
      }
    } catch { /* 单条失败不影响整体 */ }
  }

  // 独立开发者识别：只对最有价值的（新 App / ≤90天上榜者）做，控制请求数
  const indieTargets = newEntrants.filter((a) => a.brand_new || a.freshly_verified).slice(0, indieScanMax);
  for (const app of indieTargets) {
    try {
      const dev = await searchDeveloperApps(app.developer, app.region);
      app.developer_app_count = dev.count;
      app.is_indie = dev.count > 0 && dev.count <= 2;
      app.tier = brandTier(app.developer, dev.count);
    } catch {
      app.developer_app_count = null;
      app.is_indie = null;
    }
  }

  // 去重版本供报告/RSS/前端使用（同一 App 多区在榜只算一款）
  const youngDeduped = dedupeApps(youngOnCharts);

  await writeFile(join(dataDir, "new-entrants.json"), JSON.stringify({
    compared_against: prevDir,
    regions: REGIONS,
    new_entrants: newEntrants,
    young_on_charts: youngOnCharts,
    young_deduped: youngDeduped,
  }, null, 1));

  return {
    prev_dir: prevDir,
    entrant_count: newEntrants.length,
    freshly_verified: newEntrants.filter((a) => a.freshly_verified).length,
    brand_new: newEntrants.filter((a) => a.brand_new).length,
    young_count: youngOnCharts.length,
    young_new: youngOnCharts.filter((a) => a.brand_new).length,
    young_on_charts: youngOnCharts,
    young_deduped: youngDeduped,
    new_entrants: newEntrants,
  };
}
