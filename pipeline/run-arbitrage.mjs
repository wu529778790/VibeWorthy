// 管道 C：跨区搬运机会 —— 对候选 App 做全部热门区域的 lookup 矩阵，
// 输出“在榜区域 + 空缺区域”组合信号（进国/出海/跨区机会）。
// 注意：查不到 ≠ 没人搬运过（可能下架/改名），产出为候选线索，需人工复核。
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lookup, searchApps, daysSince, isGameGenre } from "./lib/itunes.mjs";
import { brandTier } from "./lib/brands.mjs";
import { REGIONS, REGION_CCS, REGION_LABELS } from "./regions.mjs";

// 监管性排除：下面这些类目/关键词的 App"未上架国区"是牌照与监管问题（赌博/直播/地图资质），
// 不是"没人想到"——列为进国机会是误导（DraftKings/Twitch/Waze 教训，2026-09-10 复盘）。
// 对搬运候选直接排除；不影响榜单展示（管道 A/B）。
const REGULATORY_GENRES = new Set(["6014"]); // 6014 = Casino（博彩游戏子类）
const REGULATORY_NAME_RE = new RegExp(
  [
    "casino", "gambling", "poker", "bingo", "blackjack", "roulette", "slot machine",
    "slots\\b", "\\bbets?\\b", "betting", "sportsbook", "lottery", "jackpot", "vegas",
    "twitch", "bigo", "live stream", "livestream",
    "waze", "navigation", "\\bgps\\b", "google maps", "apple maps",
  ].join("|"),
  "i",
);
export function isRegulatoryBlocked(app) {
  if (app.category_id != null && REGULATORY_GENRES.has(String(app.category_id))) return true;
  const hay = `${app.name ?? ""} ${app.category ?? ""}`;
  return REGULATORY_NAME_RE.test(hay);
}

// 名称里没有检索价值的词（拿去搜国区只会带偏结果）
const NAME_STOPWORDS = new Set([
  "pro", "hd", "lite", "plus", "premium", "app", "free", "game", "games",
  "mobile", "the", "a", "an", "for", "my", "me", "of",
]);

function nameTokens(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter((t) => t && !NAME_STOPWORDS.has(t));
}

// 克隆检测 v1：进国候选“未上架国区”≠ 国区没有同概念产品（README：未上架的最大原因
// 往往是已有本土克隆但名字不同）。按名称关键词搜国区、留同品类结果作“疑似同类”
// （本土克隆或本土竞品），供人工复核。v1 只搜 App Store 国区（零新增依赖）；
// 安卓市场/小程序对齐是 v2，等 v1 的命中率被人肉复核过再决定。
export async function findCnSimilar(app) {
  const tokens = nameTokens(app.name);
  if (!tokens.length) return [];
  // CJK 名称天然整名为一词，直接整名搜；拉丁名取信息量最大的前 3 个词
  const term = tokens.slice(0, 3).join(" ");
  const results = await searchApps(term, "cn", 25);
  const srcTokens = new Set(tokens);
  const sameGenre = (r) =>
    (app.category_id != null && r.genre_id != null && r.genre_id === app.category_id) ||
    (app.category_id == null && app.is_game != null && r.genre_id != null && isGameGenre(r.genre_id) === app.is_game);
  return results
    .filter((r) => r.id !== String(app.id) && sameGenre(r))
    .map((r) => ({ ...r, age_days: daysSince(r.releaseDate), name_overlap: nameTokens(r.name ?? "").filter((t) => srcTokens.has(t)).length }))
    // 名称无重合的大厂产品基本是同品类噪音（比如搜索词撞上大厂同类），只留名称沾边的大厂
    .filter((r) => r.name_overlap > 0 || brandTier(r.developer, null) !== "brand")
    .sort((a, b) => b.name_overlap - a.name_overlap || (a.age_days ?? 9999) - (b.age_days ?? 9999))
    .slice(0, 3);
}

export async function runArbitrage(dataRoot, today, { maxCandidates = 15 } = {}) {
  const dataDir = join(dataRoot, today);

  // 候选优先级：榜单新面孔 > 美区付费榜 11 名之后补位（indie 密集区）；应用优先于游戏。
  // brand 档直接排除：知名公司上榜没有搬运参考价值（你不会去仿一个沃尔玛）。
  // 监管类（赌博/直播/导航）同样排除：未上架是牌照问题，不是机会。
  let excludedRegulatory = 0;
  const candidates = [];
  try {
    const ne = JSON.parse(await readFile(join(dataDir, "new-entrants.json"), "utf8"));
    // 大厂过滤：tier 只有被 indie 识别扫过的少数条目才有，其余按开发者名兜底判断
    const notBrand = (a) => (a.tier ?? brandTier(a.developer, null)) !== "brand";
    // 榜单新面孔内部也去重（freshly_verified 优先排前），否则重复项会占掉 maxCandidates 名额
    const pool = ne.new_entrants.filter(notBrand);
    excludedRegulatory += pool.filter(isRegulatoryBlocked).length;
    candidates.push(
      ...pool.filter((a) => !isRegulatoryBlocked(a) && a.freshly_verified),
      ...pool.filter((a) => !isRegulatoryBlocked(a) && !a.freshly_verified),
    );
  } catch { /* 无文件 */ }
  try {
    const charts = JSON.parse(await readFile(join(dataDir, "charts-us.json"), "utf8"));
    const pool = [...(charts.paid ?? []).filter((a) => a.rank > 10), ...(charts.grossing ?? [])];
    for (const app of pool) {
      if (candidates.length >= maxCandidates * 2) break;
      if (brandTier(app.developer) === "brand") continue;
      if (isRegulatoryBlocked(app)) { excludedRegulatory++; continue; }
      if (!candidates.some((c) => c.id === app.id)) {
        candidates.push({
          ...app, region: "us", chart: "paid",
          is_game: isGameGenre(app.category_id ?? null),
        });
      }
    }
  } catch { /* 无文件 */ }
  candidates.sort((a, b) => (a.is_game === true ? 1 : 0) - (b.is_game === true ? 1 : 0)); // 应用优先，稳定排序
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
    const missingNames = missing.map((r) => r.label).join("/");
    const inUS = matrix.us?.available === true;
    const inCN = matrix.cn?.available === true;
    // 可执行度评分（10 分制）：应用 > 游戏；indie、年轻、榜位强加分；
    // 只缺中国（进国）或只缺美国（出海）= 最干净的单一市场机会，加分
    let score = 0;
    if (app.is_game === false) score += 2; else if (app.is_game == null) score += 1;
    if (app.is_indie === true) score += 2;
    if (app.age_days != null && app.age_days <= 30) score += 1;
    if (app.rank != null && app.rank <= 50) score += 1;
    if (app.rank != null && app.rank <= 20) score += 1;
    let direction = "cross";
    if (inUS && matrix.cn?.available === false) {
      direction = "in";
      score += missing.length === 1 ? 3 : 2;
    } else if (inCN && matrix.us?.available === false) {
      direction = "out";
      score += missing.length === 1 ? 3 : 2;
    } else if (missing.length) {
      score += 1;
    }
    score = Math.min(10, score);
    const gameNote = app.is_game === true && matrix.cn?.available === false ? "（游戏进国需版号，难度高）" : "";
    // 克隆检测 v1：只对未上架国区的候选做（每候选 1 次搜索请求），失败不影响主流程
    let cnSimilar = null;
    if (matrix.cn?.available === false) {
      try { cnSimilar = await findCnSimilar(app); } catch { /* 检索失败则跳过 */ }
    }
    let hint = null;
    if (missing.length) {
      if (direction === "in") hint = `进国候选${gameNote}：美区在榜，未上架：${missingNames}`;
      else if (direction === "out") hint = `出海候选：中国区在榜，未上架：${missingNames}`;
      else hint = `跨区机会：${REGION_LABELS[app.region] ?? app.region}区在榜，未上架：${missingNames}`;
      if (cnSimilar?.length) hint += `；国区疑似同类：${cnSimilar.map((s) => s.name).join("、")}`;
    }
    results.push({
      id: app.id,
      name: app.name,
      developer: app.developer,
      category: app.category,
      is_game: app.is_game ?? null,
      is_indie: app.is_indie ?? null,
      score,
      direction,
      source_region: app.region,
      releaseDate: app.releaseDate ?? null,
      age_days: app.age_days ?? null,
      regions: matrix,
      cn_similar: cnSimilar,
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
    excluded_regulatory: excludedRegulatory,
    results,
  };
}
