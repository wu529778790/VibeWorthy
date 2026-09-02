// 管道 B：榜单快照（free/paid/grossing × us/cn）+ 与上一快照日比对，找出“新上榜者”
// 🔥 上架 ≤90 天即上榜 = 最强“刚被市场验证”信号；🆕 上架 ≤30 天的新 App = 管道 A 产出
// 注：newapplications RSS 已失效（2026-09-03 实测全区卡在 7 月初），
// 管道 A 改由“榜单新面孔中上架≤30天的 App”承担——数量少但信号强。
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchChart, lookup, searchDeveloperApps, daysSince } from "./lib/itunes.mjs";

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

export async function runCharts(dataRoot, today, { indieScanMax = 6 } = {}) {
  const dataDir = join(dataRoot, today);
  await mkdir(dataDir, { recursive: true });

  const charts = {};
  for (const cc of ["us", "cn"]) {
    charts[cc] = {};
    for (const [apiKind, key] of KINDS) {
      const list = await fetchChart(cc, apiKind);
      charts[cc][key] = list.map(({ url, price, ...rest }) => rest); // 榜单快照不需要冗余字段
    }
    await writeFile(join(dataDir, `charts-${cc}.json`), JSON.stringify(charts[cc], null, 1));
  }

  // 与上一个快照日比对
  const prevDir = await findPrevSnapshot(dataRoot, today);
  const prev = {};
  if (prevDir) {
    for (const cc of ["us", "cn"]) {
      try {
        prev[cc] = JSON.parse(await readFile(join(dataRoot, prevDir, `charts-${cc}.json`), "utf8"));
      } catch { /* 缺文件则该区无对比 */ }
    }
  }

  const seen = new Set();
  const newEntrants = [];
  for (const cc of ["us", "cn"]) {
    if (!prev[cc]) continue;
    for (const [key] of KINDS) {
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
    } catch {
      app.developer_app_count = null;
      app.is_indie = null;
    }
  }

  await writeFile(join(dataDir, "new-entrants.json"), JSON.stringify({
    compared_against: prevDir,
    new_entrants: newEntrants,
  }, null, 1));

  return {
    prev_dir: prevDir,
    entrant_count: newEntrants.length,
    freshly_verified: newEntrants.filter((a) => a.freshly_verified).length,
    brand_new: newEntrants.filter((a) => a.brand_new).length,
    new_entrants: newEntrants,
  };
}
