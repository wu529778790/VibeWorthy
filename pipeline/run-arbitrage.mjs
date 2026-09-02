// 管道 C：跨区搬运机会 —— 对候选 App 做多区域 lookup 矩阵，
// 找 “US 火但 CN 无” → 进国候选；“CN 火但 US 无” → 出海候选。
// 注意：查不到 ≠ 没人搬运过（可能下架/改名），产出为候选线索，需人工复核。
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lookup } from "./lib/itunes.mjs";

const REGIONS = ["us", "cn", "jp", "gb", "tw", "kr"];

export async function runArbitrage(dataRoot, today, { maxCandidates = 8 } = {}) {
  const dataDir = join(dataRoot, today);

  // 候选优先级：榜单新面孔 > 美区畅销榜头部补位（首日无快照对比时兜底）
  const candidates = [];
  try {
    const ne = JSON.parse(await readFile(join(dataDir, "new-entrants.json"), "utf8"));
    candidates.push(...ne.new_entrants.filter((a) => a.freshly_verified), ...ne.new_entrants);
  } catch { /* 无文件 */ }
  try {
    const charts = JSON.parse(await readFile(join(dataDir, "charts-us.json"), "utf8"));
    // 兜底候选：优先付费榜 11 名之后（indie 密集区），畅销榜头部多为大厂、监管性缺席无搬运价值
    const pool = [...(charts.paid ?? []).filter((a) => a.rank > 10), ...(charts.grossing ?? [])];
    for (const app of pool) {
      if (candidates.length >= maxCandidates) break;
      if (!candidates.some((c) => c.id === app.id)) candidates.push({ ...app, region: "us", chart: app.rank > 10 && charts.paid?.some((p) => p.id === app.id) ? "paid" : "grossing" });
    }
  } catch { /* 无文件 */ }
  const picked = candidates.slice(0, maxCandidates);

  const results = [];
  for (const app of picked) {
    const matrix = {};
    const known = { us: app.region === "us", cn: app.region === "cn" };
    for (const cc of REGIONS) {
      if (known[cc]) { matrix[cc] = { available: true, evidence: `${app.chart} 榜 #${app.rank}（${app.region.toUpperCase()}）` }; continue; }
      try {
        const hit = await lookup(app.id, cc);
        matrix[cc] = hit
          ? { available: true, name: hit.trackName ?? app.name }
          : { available: false };
      } catch (err) {
        matrix[cc] = { available: null, error: String(err.message ?? err) };
      }
    }
    const inUS = matrix.us?.available === true;
    const inCN = matrix.cn?.available === true;
    const hint =
      inUS && !inCN ? "进国候选：美区在榜，中国区未上架"
      : inCN && !inUS ? "出海候选：中国区在榜，美区未上架"
      : null;
    results.push({
      id: app.id,
      name: app.name,
      developer: app.developer,
      category: app.category,
      releaseDate: app.releaseDate ?? null,
      age_days: app.age_days ?? null,
      regions: matrix,
      arbitrage_hint: hint,
      caveat: "未上架≠没人搬运过（可能下架/改名），需人工复核",
    });
  }

  await writeFile(join(dataDir, "arbitrage.json"), JSON.stringify({ candidates: results }, null, 1));
  return {
    checked: results.length,
    opportunities: results.filter((r) => r.arbitrage_hint).length,
    results,
  };
}
