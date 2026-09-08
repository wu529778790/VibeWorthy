// 每日入库:把当日 JSON 快照同步进 Turso。只写不读(全部 upsert,幂等,可安全重跑),
// 读取只发生在 insights.mjs 的每日一次聚合。数据库不可用时静默跳过,不影响管道其余部分。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { batch, ensureSchema, tursoEnabled } from "./turso.mjs";
import { REGIONS } from "../regions.mjs";

const readJson = async (p) => {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
};

// SQLite 变量数上限(Turso 默认 999)——按列数折算每条语句的行数,留足余量
function chunkInsert(table, cols, rows, { rowsPerStmt = 40 } = {}) {
  const stmts = [];
  for (let i = 0; i < rows.length; i += rowsPerStmt) {
    const part = rows.slice(i, i + rowsPerStmt);
    const placeholders = part.map(() => `(${cols.map(() => "?").join(",")})`).join(",");
    stmts.push({ sql: `INSERT OR REPLACE INTO ${table} (${cols.join(",")}) VALUES ${placeholders}`, args: part.flat() });
  }
  return stmts;
}

export async function syncDay(dataRoot, today) {
  if (!tursoEnabled) return { skipped: true, reason: "未配置 TURSO_DATABASE_URL/TURSO_AUTH_TOKEN" };
  await ensureSchema();
  const stats = {};
  const dir = join(dataRoot, today);

  // —— 1. 榜单快照(量最大:8 区 × 3 榜 × ≤200 条)——
  const chartRows = [];
  for (const { cc } of REGIONS) {
    const j = await readJson(join(dir, `charts-${cc}.json`));
    for (const chart of ["grossing", "paid", "free"]) {
      for (const a of j?.[chart] ?? []) {
        chartRows.push([
          today, cc, chart, a.rank ?? 0, String(a.id), a.bundleId ?? null, a.name ?? null,
          a.developer ?? null, a.category ?? null, a.releaseDate ?? null,
          null, null, null, null, // age_days/tier 不在榜单快照里,由 app_signals 承载
        ]);
      }
    }
  }
  await batch(chunkInsert("chart_entries",
    ["day", "region", "chart", "rank", "app_id", "bundle_id", "name", "developer", "category", "release_date", "age_days", "is_game", "is_indie", "tier"],
    chartRows));
  stats.chart_entries = chartRows.length;

  // —— 2. 年轻 App 信号(去重名单 + 榜单新面孔)——
  const ne = await readJson(join(dir, "new-entrants.json"));
  const sigRows = [];
  const seenIds = new Set();
  for (const a of ne?.young_deduped ?? []) {
    seenIds.add(String(a.id));
    sigRows.push([
      today, String(a.id), a.name ?? null, a.developer ?? null, a.category ?? null,
      a.region ?? null, a.chart ?? null, a.rank ?? null, a.region_count ?? null,
      a.age_days ?? null, a.releaseDate ?? null,
      a.brand_new ? 1 : 0, a.freshly_verified ? 1 : 0,
      a.is_game == null ? null : a.is_game ? 1 : 0,
      a.is_indie == null ? null : a.is_indie ? 1 : 0, a.tier ?? null,
    ]);
  }
  for (const a of ne?.new_entrants ?? []) {
    if (seenIds.has(String(a.id))) continue;
    sigRows.push([
      today, String(a.id), a.name ?? null, a.developer ?? null, a.category ?? null,
      a.region ?? null, a.chart ?? null, a.rank ?? null, null,
      a.age_days ?? null, a.releaseDate ?? null,
      a.brand_new ? 1 : 0, a.freshly_verified ? 1 : 0,
      a.is_game == null ? null : a.is_game ? 1 : 0,
      a.is_indie == null ? null : a.is_indie ? 1 : 0, a.tier ?? null,
    ]);
  }
  await batch(chunkInsert("app_signals",
    ["day", "app_id", "name", "developer", "category", "region", "chart", "rank", "region_count", "age_days", "release_date", "brand_new", "freshly_verified", "is_game", "is_indie", "tier"],
    sigRows));
  stats.app_signals = sigRows.length;

  // —— 3. Web 信号(HN / TrustMRR / IH / PH / 打赏),每天每条目一行 → 收入与热度成时间序列 ——
  const webRows = [];
  const hn = await readJson(join(dir, "show-hn.json"));
  for (const h of hn?.items ?? []) {
    webRows.push(["show_hn", String(h.id), today, "item", h.name ?? null, h.url ?? null, null, null, h.author ?? null,
      h.points ?? null, h.comments ?? null, null, null, null, null, null]);
  }
  const tm = await readJson(join(dir, "trustmrr.json"));
  const tmItems = new Map();
  for (const s of tm?.digest ?? []) tmItems.set(s.slug, { ...s, kind: "digest" });
  for (const s of [...(tm?.signals?.new_faces ?? []), ...(tm?.signals?.revenue_movers ?? [])]) {
    const cur = tmItems.get(s.slug);
    tmItems.set(s.slug, { ...cur, ...s, kind: s.signal ?? cur?.kind ?? "signal" });
  }
  for (const [slug, s] of tmItems) {
    webRows.push(["trustmrr", slug, today, s.kind ?? "digest", s.name ?? null, s.url ?? null, s.description ?? null,
      s.category ?? null, null, null, null, s.revenue_last30d ?? null, s.prev_revenue_last30d ?? null,
      s.revenue_delta ?? null, s.on_sale ? 1 : 0, s.growth30d ?? null]);
  }
  const ih = await readJson(join(dir, "indiehackers.json"));
  const ihItems = new Map();
  for (const s of ih?.latest ?? []) ihItems.set(s.slug, { ...s, kind: "item" });
  for (const s of ih?.signals?.new_faces ?? []) ihItems.set(s.slug, { ...ihItems.get(s.slug), ...s, kind: "new_face" });
  for (const [slug, s] of ihItems) {
    webRows.push(["indiehackers", slug, today, s.kind ?? "item", s.name ?? null, s.url ?? null, s.tagline ?? null, null, null,
      null, null, s.revenue_monthly ?? null, null, null, null, null]);
  }
  const ph = await readJson(join(dir, "producthunt.json"));
  for (const p of ph?.items ?? []) {
    webRows.push(["producthunt", String(p.id), today, "launch", p.name ?? null, p.url ?? null, p.tagline ?? null, null, p.author ?? null,
      null, null, null, null, null, null, null]);
  }
  const tips = await readJson(join(dir, "tips.json"));
  for (const t of tips?.found ?? []) {
    for (const ch of t.found ?? []) {
      webRows.push(["tips", `${ch.platform}:${ch.handle}`, today, "tip", t.domain, ch.url ?? null, null, null, null,
        null, null, null, null, null, null, null]);
    }
  }
  if (webRows.length) {
    await batch(chunkInsert("web_signals",
      ["source", "external_id", "day", "kind", "name", "url", "tagline", "category", "author", "points", "comments", "revenue", "revenue_prev", "revenue_delta", "on_sale", "growth30d"],
      webRows, { rowsPerStmt: 32 }));
  }
  stats.web_signals = webRows.length;

  // —— 3b. 小游戏榜单（管道 E）：微信双榜按游戏 × 日入行（rank 等放 meta JSON，web_signals 无 rank 列）；
  //        抖音热词只落文件不入库（全站热词与小游戏聚合无关）；抖音月榜一篇文章一行 ——
  const wxRows = [];
  const wx = await readJson(join(dir, "wxyx.json"));
  for (const g of wx?.bestsell ?? []) {
    wxRows.push(["wxyx", g.pkg_name, today, "bestsell", g.name, g.url, `微信小游戏畅销榜 #${g.rank}`, null, null,
      null, null, null, null, null, null, null,
      JSON.stringify({ rank: g.rank, prev_rank: g.prev_rank ?? null, rank_delta: g.rank_delta ?? null, is_new: !!g.is_new, developer: g.developer })]);
  }
  for (const g of wx?.new_games ?? []) {
    wxRows.push(["wxyx", g.pkg_name, today, "newgame", g.name, g.url, `微信小游戏新游榜 #${g.rank}`, null, null,
      null, null, null, null, null, null, null,
      JSON.stringify({ rank: g.rank, is_new: !!g.is_new, developer: g.developer })]);
  }
  const dy = await readJson(join(dir, "wxyx-douyin.json"));
  if (dy) {
    wxRows.push(["wxyx", `douyin:${dy.month}`, today, "douyin_month", `抖音小游戏月榜 ${dy.month}`, dy.article_url ?? null,
      (dy.top10 ?? []).slice(0, 5).join("、"), null, null,
      null, null, null, null, null, null, null,
      JSON.stringify({ top10: dy.top10 ?? [] })]);
  }
  if (wxRows.length) {
    await batch(chunkInsert("web_signals",
      ["source", "external_id", "day", "kind", "name", "url", "tagline", "category", "author", "points", "comments", "revenue", "revenue_prev", "revenue_delta", "on_sale", "growth30d", "meta"],
      wxRows, { rowsPerStmt: 30 }));
  }
  stats.wxyx_signals = wxRows.length;

  // —— 4. 搬运机会(仅命中 arbitrage_hint 的候选)——
  const arb = await readJson(join(dir, "arbitrage.json"));
  const arbRows = (arb?.candidates ?? []).filter((r) => r.arbitrage_hint).map((r) => [
    today, String(r.id), r.name ?? null, r.developer ?? null, r.category ?? null,
    r.direction ?? null, r.source_region ?? null, r.score ?? null, r.age_days ?? null,
    r.is_game == null ? null : r.is_game ? 1 : 0,
    r.is_indie == null ? null : r.is_indie ? 1 : 0,
    r.regions?.[r.source_region]?.evidence ?? null, r.arbitrage_hint ?? null,
    JSON.stringify(r.missing_regions ?? []),
  ]);
  await batch(chunkInsert("arbitrage",
    ["day", "app_id", "name", "developer", "category", "direction", "source_region", "score", "age_days", "is_game", "is_indie", "evidence", "hint", "missing"],
    arbRows, { rowsPerStmt: 25 }));
  stats.arbitrage = arbRows.length;

  await batch([
    { sql: "INSERT OR REPLACE INTO sync_meta(key,value) VALUES ('last_sync_day',?)", args: [today] },
    { sql: "INSERT OR REPLACE INTO sync_meta(key,value) VALUES ('last_sync_at',?)", args: [new Date().toISOString()] },
  ]);
  return { skipped: false, ...stats };
}
