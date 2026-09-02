// 管道 C：跨区搬运机会 —— 对候选 App 做全部热门区域的 lookup 矩阵，
// 输出“在榜区域 + 空缺区域”组合信号（进国/出海/跨区机会）。
// 注意：查不到 ≠ 没人搬运过（可能下架/改名），产出为候选线索，需人工复核。
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lookup } from "./lib/itunes.mjs";
import { REGIONS, REGION_CCS, REGION_LABELS } from "./regions.mjs";

export async function runArbitrage(dataRoot, today, { maxCandidates = 8 } = {}) {
  const dataDir = join(dataRoot, today);

  // 候选优先级：榜单新面孔 > 美区付费榜 11 名之后补位（indie 密集区）
  const candidates = [];
  try {
    const ne = JSON.parse(await readFile(join(dataDir, "new-entrants.json"), "utf8"));
    candidates.push(...ne.new_entrants.filter((a) => a.freshly_verified), ...ne.new_entrants);
  } catch { /* 无文件 */ }
  try {
    const charts = JSON.parse(await readFile(join(dataDir, "charts-us.json"), "utf8"));
    const pool = [...(charts.paid ?? []).filter((a) => a.rank > 10), ...(charts.grossing ?? [])];
    for (const app of pool) {
      if (candidates.length >= maxCandidates) break;
      if (!candidates.some((c) => c.id === app.id)) candidates.push({ ...app, region: "us", chart: "paid" });
    }
  } catch { /* 无文件 */ }
  const picked = candidates.slice(0, maxCandidates);

  const results = [];
  for (const app of picked) {
    const matrix = {};
    for (const cc of REGION_CCS) {
      if (cc === app.region) {
        matrix[cc] = { available: true, evidence: `${app.chart} 榜 #${app.rank}（${(REGION_LABELS[cc] ?? cc)}）` };
        continue;
      }
      try {
        const hit = await lookup(app.id, cc);
        matrix[cc] = hit ? { available: true, name: hit.trackName ?? app.name } : { available: false };
      } catch (err) {
        matrix[cc] = { available: null, error: String(err.message ?? err) };
      }
    }
    const missing = REGIONS.filter((r) => matrix[r.cc]?.available === false);
    const inUS = matrix.us?.available === true;
    const inCN = matrix.cn?.available === true;
    const missingNames = missing.map((r) => r.label).join("/");
    let hint = null;
    if (missing.length) {
      if (inUS && matrix.cn?.available === false) hint = `进国候选：美区在榜，未上架：${missingNames}`;
      else if (inCN && matrix.us?.available === false) hint = `出海候选：中国区在榜，未上架：${missingNames}`;
      else hint = `跨区机会：${REGION_LABELS[app.region] ?? app.region}区在榜，未上架：${missingNames}`;
    }
    results.push({
      id: app.id,
      name: app.name,
      developer: app.developer,
      category: app.category,
      source_region: app.region,
      releaseDate: app.releaseDate ?? null,
      age_days: app.age_days ?? null,
      regions: matrix,
      arbitrage_hint: hint,
      missing_regions: missing.map((r) => r.cc),
      caveat: "未上架≠没人搬运过（可能下架/改名），需人工复核",
    });
  }

  await writeFile(join(dataDir, "arbitrage.json"), JSON.stringify({ regions: REGIONS, candidates: results }, null, 1));
  const opps = results.filter((r) => r.arbitrage_hint);
  return {
    checked: results.length,
    opportunities: opps.length,
    results,
  };
}
