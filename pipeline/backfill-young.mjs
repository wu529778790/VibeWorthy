// 回填历史日期的 young_on_charts（用于“年轻 App 扫描”上线前的旧快照）：
// 从当日榜单快照里筛出新号段 App（id ≥ 67.5 亿 ≈ 2026-05 后上架），逐个 lookup 上架日期。
// 用法：node pipeline/backfill-young.mjs 2026-09-02
import { readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { lookup, daysSince } from "./lib/itunes.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ID_CUTOFF = 6_750_000_000; // 新 App 号段下界，更小的必然超过 90 天，跳过

const date = process.argv[2];
if (!date) { console.error("用法: node pipeline/backfill-young.mjs <YYYY-MM-DD>"); process.exit(1); }

const nePath = join(ROOT, "data", date, "new-entrants.json");
const ne = JSON.parse(await readFile(nePath, "utf8"));
if (ne.young_on_charts?.length) { console.log(`${date} 已有 young_on_charts（${ne.young_on_charts.length} 条），跳过`); process.exit(0); }

// 收集快照里 free/paid 榜的新号段 App（榜单快照含分类）
const candidates = new Map();
for (const cc of ["us", "cn"]) {
  const charts = JSON.parse(await readFile(join(ROOT, "data", date, `charts-${cc}.json`), "utf8"));
  for (const key of ["free", "paid"]) {
    for (const a of charts[key] ?? []) {
      if (Number(a.id) < ID_CUTOFF) continue;
      const id = String(a.id);
      if (!candidates.has(id)) candidates.set(id, { id, name: a.name, developer: a.developer, category: a.category ?? null, region: cc, chart: key, rank: a.rank });
    }
  }
}
console.log(`候选 ${candidates.size} 个，开始 lookup…`);

const young = [];
for (const c of candidates.values()) {
  try {
    const full = await lookup(c.id, c.region);
    const age = full?.releaseDate ? daysSince(full.releaseDate) : null;
    if (age == null || age > 90) continue;
    young.push({
      id: c.id, name: c.name, developer: c.developer, url: full.trackViewUrl ?? null,
      category: c.category, releaseDate: full.releaseDate, age_days: age,
      brand_new: age <= 30, freshly_verified: true,
      region: c.region, chart: c.chart, rank: c.rank,
      _backfilled: true,
    });
  } catch (err) { console.warn(`  lookup 失败 ${c.id}: ${err.message}`); }
}
young.sort((a, b) => a.age_days - b.age_days);

ne.young_on_charts = young;
await writeFile(nePath, JSON.stringify(ne, null, 1));
console.log(`${date} 回填完成：≤30天 ${young.filter((a) => a.brand_new).length} / 31-90天 ${young.filter((a) => !a.brand_new).length} → ${nePath}`);
