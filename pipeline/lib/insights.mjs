// 结论层:历史聚合(Build/Watch/Skip 判定 + 一句话理由)。
// 数据底座优先走 Turso(一次批量请求,拉 28 天窗口在 Node 内聚合——库上只发生这一次读);
// 数据库不可用时回退为本地 JSON 文件聚合,保证 insights 始终能生成。
// 产出 data/insights.json:前端与 MCP 都只读这个静态文件,永远不直连数据库。
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { batch, tursoEnabled } from "./turso.mjs";

const readJson = async (p) => {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
};

const daysAgo = (today, n) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

// —— 判定规则(与「口径与边界」一致):——
// build  = 值得深入研究/动手:规模、持续性、趋势三个信号里至少占两个
// watch  = 有势头但证据不足:再观察一个窗口
// skip   = 单日尖峰或信号太弱:仅记录,不占注意力
const VERDICT_LABEL = { build: "建议做", watch: "继续观察", skip: "仅记录" };
const CHART_LABEL = { paid: "付费榜", grossing: "畅销榜", free: "免费榜" };
// build 是稀缺判定——判定通胀会摧毁"建议做"的可信度（2026-09-10 复盘：
// 几十条全 build + 模板句理由 = 用户无法从中做决策）。每个板块每窗口最多 BUILD_CAP 条。
const BUILD_CAP = 2;

const appEvidence = (a) => {
  const region = String(a.best_region ?? "").toUpperCase();
  return `${region} ${CHART_LABEL[a.chart] ?? a.chart ?? ""}最好 #${a.best_rank},最新 #${a.latest_rank ?? "?"}`;
};

function appVerdict(a, win) {
  const chartLabel = CHART_LABEL[a.chart] ?? a.chart ?? "";
  const evidence = appEvidence(a);
  if (a.latest_age != null && a.latest_age <= 30) {
    if (a.days >= 3) return ["watch", `≤30 天新 App 连续 ${a.days} 天在榜(${evidence})`];
    return ["skip", "首日冲榜,持续性未确认"];
  }
  // build 只给"真金白银"的榜：付费/畅销。免费榜在榜 ≠ 赚钱（下载量信号,非收入信号）
  if ((a.chart === "paid" || a.chart === "grossing") && a.days >= 5 && a.latest_rank != null && a.latest_rank <= a.best_rank + 20) {
    return ["build", `${chartLabel}连续 ${a.days} 天在榜(${evidence})——付费行为持续验证中`];
  }
  if (a.days >= 3) return ["watch", `${chartLabel}在榜 ${a.days} 天,趋势未确认,再观察一个窗口(${evidence})`];
  return ["skip", `持续性不足(在榜 ${a.days} 天)`];
}

function arbVerdict(a) {
  if (a.days >= 3 && a.best_score >= 8) return ["build", `连续 ${a.days} 天命中搬运机会,可执行度最高 ${a.best_score}/10`];
  if (a.days >= 2 || a.best_score >= 6) return ["watch", `可执行度 ${a.best_score}/10,命中 ${a.days} 天——先做关键词验证`];
  return ["skip", "可执行度偏低或仅出现一次"];
}

// build 限量:列表已按 verdict→强度排序,只保留前 BUILD_CAP 条 build,其余降级 watch。
// 降级理由必须诚实——不是证据消失,而是"名额"逻辑(稀缺性本身就是产品决策)。
function capBuilds(list, demoteWhy) {
  let kept = 0;
  for (const a of list) {
    if (a.verdict !== "build") continue;
    kept += 1;
    if (kept > BUILD_CAP) { a.verdict = "watch"; a.why = demoteWhy(a); }
  }
}

function webVerdict(a) {
  if (a.source === "wxyx") {
    const meta = a.meta ?? {};
    if (a.kind === "douyin_month") return ["skip", "抖音月度快照,仅记录"];
    if (a.kind === "newgame") {
      if (a.days >= 3) return ["watch", `微信小游戏新游榜连续 ${a.days} 天在榜(当前 #${meta.rank ?? "?"})——增长动作持续`];
      if (a.days >= 2) return ["watch", `新游榜在榜 ${a.days} 天,再观察一天`];
      return ["skip", "新游榜单日露脸"];
    }
    // 畅销榜（收入排名代理）。注意：头部游戏每天都在榜，"连续 N 天在榜"是存量大盘的
    // 常态而非新信号——判 build 会让小游戏线永远被大盘游戏占据。这条线可操作的是
    // 变化（新进榜/跃升），所以全档封顶 watch，不产生 build。
    if ((meta.rank_delta ?? 0) >= 5) return ["watch", `畅销榜 #${meta.prev_rank}→#${meta.rank}(+${meta.rank_delta}),收入明显上升`];
    if (a.days >= 5) return ["watch", `畅销榜连续 ${a.days} 天在榜,最高 #${meta.best_rank ?? "?"}——收入稳定在线(存量大盘,非新信号)`];
    if (a.days >= 2) return ["watch", `畅销榜在榜 ${a.days} 天,趋势未确认`];
    return ["skip", "畅销榜单日在榜"];
  }
  if (a.source === "trustmrr") {
    if ((a.revenue ?? 0) >= 500) return ["build", `近 30 天验证收入 $${Math.round(a.revenue).toLocaleString()}(支付渠道验证),规模已起`];
    if ((a.revenue ?? 0) >= 100) return ["watch", `验证收入 $${Math.round(a.revenue).toLocaleString()}/30天——关注能否连续增长`];
    if (a.revenue_delta != null && Math.abs(a.revenue_delta) >= 0.2) {
      return ["watch", `收入 ${a.revenue_delta > 0 ? "+" : ""}${Math.round(a.revenue_delta * 100)}%(验证),方向待确认`];
    }
    return ["skip", "验证收入尚小"];
  }
  if (a.source === "show_hn") {
    if ((a.points ?? 0) >= 300) return ["watch", `Show HN ${a.points} 分——社区热度强,但热度 ≠ 收入`];
    return ["skip", "热度不足"];
  }
  if (a.source === "indiehackers") {
    if ((a.revenue ?? 0) >= 500) return ["watch", `自报收入 $${Math.round(a.revenue).toLocaleString()}/mo(未验证),可作线索`];
    return ["skip", "自报收入低或未知"];
  }
  if (a.source === "tips") {
    return ["watch", "挂了公开打赏渠道:不付费也能用仍有人掏钱——强需求信号"];
  }
  return ["skip", "发布信号,无收入证据"];
}

const rankByVerdict = (a, b) =>
  (a.verdict === "build" ? 0 : a.verdict === "watch" ? 1 : 2) - (b.verdict === "build" ? 0 : b.verdict === "watch" ? 1 : 2)
  || (b.days ?? 0) - (a.days ?? 0);

// —— 聚合 + 判定(输入:分组后的行)——
function aggregateApps(rows, win) {
  const byId = new Map();
  for (const r of rows) {
    if (r.tier === "brand") continue;
    const key = String(r.app_id);
    const cur = byId.get(key) ?? {
      id: key, days: 0, best_rank: 999, region: r.region, chart: r.chart,
      brand_new: false, latest_rank: null, latest_age: null, is_indie: null, is_game: null,
    };
    cur.days += 1;
    cur.best_rank = Math.min(cur.best_rank, r.rank ?? 999);
    // 取最新一天的属性(名字/榜位/上架天数随时间变化,以最后一天为准)
    if (!cur.latest_day || r.day >= cur.latest_day) {
      cur.latest_day = r.day;
      cur.name = r.name ?? cur.name;
      cur.category = r.category ?? cur.category;
      cur.latest_rank = r.rank ?? cur.latest_rank;
      cur.latest_age = r.age_days ?? cur.latest_age;
      cur.region = r.region ?? cur.region;
      cur.chart = r.chart ?? cur.chart;
      cur.is_indie = r.is_indie ?? cur.is_indie;
      cur.is_game = r.is_game ?? cur.is_game;
    }
    cur.brand_new = cur.brand_new || !!r.brand_new;
    byId.set(key, cur);
  }
  return [...byId.values()].map((a) => {
    a.best_region = a.region;
    const [verdict, why] = appVerdict(a, win);
    a.best_rank = a.best_rank === 999 ? null : a.best_rank;
    a.verdict = verdict; a.why = why;
    a.url = `https://apps.apple.com/${a.region}/app/id${a.id}`;
    return a;
  }).filter((a) => a.verdict !== "skip" || a.days >= 2)
    .sort(rankByVerdict);
}

function aggregateWeb(rows) {
  const byId = new Map();
  for (const r of rows) {
    const key = `${r.source}:${r.external_id}`;
    const cur = byId.get(key) ?? { source: r.source, external_id: String(r.external_id), days: 0, first_day: r.day, revenue: null, points: 0, kind: r.kind, meta: null };
    cur.days += 1;
    cur.name = r.name ?? cur.name;
    cur.url = r.url ?? cur.url;
    cur.category = r.category ?? cur.category;
    cur.tagline = r.tagline ?? cur.tagline;
    cur.last_day = r.day;
    if (r.revenue != null) cur.revenue = r.revenue;
    if (r.revenue_delta != null) cur.revenue_delta = r.revenue_delta;
    if (r.points != null) cur.points = Math.max(cur.points, r.points);
    // 小游戏榜单(管道 E):meta 带 rank/rank_delta。跨日取最新一天的 rank/变动,并累计历史最好名次
    if (r.meta) {
      let m = null;
      try { m = typeof r.meta === "string" ? JSON.parse(r.meta) : r.meta; } catch { m = null; }
      if (m) {
        cur.kind = r.kind ?? cur.kind;
        const bestRank = Math.min(cur.meta?.best_rank ?? 999, m.rank ?? 999);
        if (!cur.meta_day || r.day >= cur.meta_day) {
          cur.meta_day = r.day;
          cur.meta = { ...m, best_rank: bestRank === 999 ? null : bestRank };
        } else if (cur.meta) {
          cur.meta.best_rank = bestRank === 999 ? cur.meta.best_rank : bestRank;
        }
      }
    }
    byId.set(key, cur);
  }
  return [...byId.values()].map((a) => {
    const [verdict, why] = webVerdict(a);
    a.verdict = verdict; a.why = why;
    return a;
  }).sort(rankByVerdict);
}

function aggregateArbitrage(rows) {
  const byId = new Map();
  for (const r of rows) {
    const key = String(r.app_id);
    const cur = byId.get(key) ?? { id: key, days: 0, best_score: 0 };
    cur.days += 1;
    cur.best_score = Math.max(cur.best_score, r.score ?? 0);
    if (!cur.latest_day || r.day >= cur.latest_day) {
      cur.latest_day = r.day;
      cur.name = r.name ?? cur.name;
      cur.category = r.category ?? cur.category;
      cur.hint = r.hint ?? cur.hint;
      cur.evidence = r.evidence ?? cur.evidence;
      cur.direction = r.direction ?? cur.direction;
      cur.source_region = r.source_region ?? cur.source_region;
      cur.age_days = r.age_days ?? cur.age_days;
    }
    byId.set(key, cur);
  }
  return [...byId.values()].map((a) => {
    const [verdict, why] = arbVerdict(a);
    a.verdict = verdict; a.why = why;
    a.url = `https://apps.apple.com/${a.source_region}/app/id${a.id}`;
    return a;
  }).filter((a) => a.verdict !== "skip")
    .sort(rankByVerdict);
}

// —— 数据源 A:Turso(每日唯一一次读,一条批量请求拉全窗口)——
async function fromDb(today, win) {
  const since = daysAgo(today, win);
  const [appRows, webRows, arbRows, tipRows] = await batch([
    { sql: "SELECT app_id, name, day, rank, region, chart, age_days, brand_new, freshly_verified, is_game, is_indie, tier, category FROM app_signals WHERE day >= ?", args: [since] },
    { sql: "SELECT source, external_id, day, kind, name, url, tagline, category, points, revenue, revenue_delta, meta FROM web_signals WHERE day >= ? AND kind != 'digest'", args: [since] },
    { sql: "SELECT app_id, name, day, direction, source_region, score, age_days, hint, evidence FROM arbitrage WHERE day >= ?", args: [since] },
    { sql: "SELECT domain, platform, handle, first_seen, last_found FROM tip_platforms WHERE last_found IS NOT NULL" },
  ]);
  return {
    apps: aggregateApps(appRows.rows, win),
    web: aggregateWeb(webRows.rows.filter((r) => r.kind !== "digest")),
    arbitrage: aggregateArbitrage(arbRows.rows),
    tips: tipRows.rows,
  };
}

// —— 数据源 B:本地 JSON 回退(数据库不可用时)——
async function fromFiles(dataRoot, today, win) {
  const dirs = (await readFile(join(dataRoot, "index.json"), "utf8").then(JSON.parse).catch(() => null))?.dates
    ?? (await readdirDates(dataRoot));
  const week = dirs.filter((d) => d <= today && d >= daysAgo(today, win));
  const appRows = [], webRows = [], arbRows = [];
  for (const day of week) {
    const ne = await readJson(join(dataRoot, day, "new-entrants.json"));
    for (const a of ne?.young_deduped ?? []) {
      appRows.push({ app_id: a.id, name: a.name, day, rank: a.rank, region: a.region, chart: a.chart, age_days: a.age_days, brand_new: a.brand_new, is_game: a.is_game, is_indie: a.is_indie, tier: a.tier, category: a.category });
    }
    for (const a of ne?.new_entrants ?? []) {
      if ((ne.young_deduped ?? []).some((y) => String(y.id) === String(a.id))) continue;
      appRows.push({ app_id: a.id, name: a.name, day, rank: a.rank, region: a.region, chart: a.chart, age_days: a.age_days, brand_new: a.brand_new, is_game: a.is_game, is_indie: a.is_indie, tier: a.tier, category: a.category });
    }
    const tm = await readJson(join(dataRoot, day, "trustmrr.json"));
    for (const s of [...(tm?.signals?.new_faces ?? []), ...(tm?.signals?.revenue_movers ?? [])]) {
      webRows.push({ source: "trustmrr", external_id: s.slug, day, name: s.name, url: s.url, category: s.category, revenue: s.revenue_last30d, revenue_delta: s.revenue_delta });
    }
    const ih = await readJson(join(dataRoot, day, "indiehackers.json"));
    for (const s of ih?.signals?.new_faces ?? []) webRows.push({ source: "indiehackers", external_id: s.slug, day, name: s.name, url: s.url, revenue: s.revenue_monthly });
    const hj = await readJson(join(dataRoot, day, "show-hn.json"));
    for (const h of hj?.items ?? []) webRows.push({ source: "show_hn", external_id: h.id, day, name: h.name, url: h.url, points: h.points });
    const pj = await readJson(join(dataRoot, day, "producthunt.json"));
    for (const p of pj?.items ?? []) webRows.push({ source: "producthunt", external_id: p.id, day, name: p.name, url: p.url });
    const tj = await readJson(join(dataRoot, day, "tips.json"));
    for (const t of tj?.found ?? []) webRows.push({ source: "tips", external_id: `${t.platform}:${t.handle}`, day, name: t.domain, url: t.url });
    // 小游戏榜单（管道 E）：本地回退时同样构造 meta 行，与 Turso 路径同口径
    const wxj = await readJson(join(dataRoot, day, "wxyx.json"));
    for (const g of wxj?.bestsell ?? []) {
      webRows.push({ source: "wxyx", external_id: g.pkg_name, day, kind: "bestsell", name: g.name, url: g.url, meta: { rank: g.rank, prev_rank: g.prev_rank ?? null, rank_delta: g.rank_delta ?? null, developer: g.developer } });
    }
    for (const g of wxj?.new_games ?? []) {
      webRows.push({ source: "wxyx", external_id: g.pkg_name, day, kind: "newgame", name: g.name, url: g.url, meta: { rank: g.rank, developer: g.developer } });
    }
    const aj = await readJson(join(dataRoot, day, "arbitrage.json"));
    for (const r of aj?.candidates ?? []) {
      if (!r.arbitrage_hint) continue;
      arbRows.push({ app_id: r.id, name: r.name, day, direction: r.direction, source_region: r.source_region, score: r.score, age_days: r.age_days, hint: r.arbitrage_hint, evidence: r.regions?.[r.source_region]?.evidence });
    }
  }
  return {
    apps: aggregateApps(appRows, win),
    web: aggregateWeb(webRows),
    arbitrage: aggregateArbitrage(arbRows),
    tips: [],
  };
}

async function readdirDates(dataRoot) {
  const { readdir } = await import("node:fs/promises");
  return (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name)).map((d) => d.name).sort();
}

// —— 本地 App 索引(供 MCP 做名字解析,零 DB 读):
// 每天从已归档的 new-entrants.json 聚出 id → 名称/在榜天数 字典,写 data/app-index.json。
// MCP 的 app_history 先在这里查名字,只在库里按 app_id(有索引)拉具体轨迹,避免 LIKE 全表扫描。
export async function buildAppIndex(dataRoot) {
  const dates = (await readJson(join(dataRoot, "index.json")))?.dates ?? (await readdirDates(dataRoot));
  const index = new Map();
  for (const day of dates) {
    const ne = await readJson(join(dataRoot, day, "new-entrants.json"));
    for (const a of [...(ne?.young_deduped ?? []), ...(ne?.new_entrants ?? [])]) {
      const cur = index.get(String(a.id)) ?? { id: String(a.id), days: 0, first_day: day, name: a.name, category: a.category, region: a.region, age_days: a.age_days };
      cur.days += 1;
      cur.last_day = day;
      if (day >= (cur.last_day ?? "")) {
        cur.name = a.name ?? cur.name;
        cur.category = a.category ?? cur.category;
        cur.age_days = a.age_days ?? cur.age_days;
      }
      index.set(String(a.id), cur);
    }
  }
  const out = { generated_at: new Date().toISOString(), apps: [...index.values()] };
  await writeFile(join(dataRoot, "app-index.json"), JSON.stringify(out, null, 1));
  return out.apps.length;
}

export async function buildInsights(dataRoot, today, { windowDays = 28 } = {}) {
  let source = "turso";
  let data;
  if (tursoEnabled) {
    try {
      data = await fromDb(today, windowDays);
    } catch (err) {
      console.error(`  insights: Turso 聚合失败(${err.message}),回退本地文件聚合`);
    }
  }
  if (!data) {
    source = "files";
    data = await fromFiles(dataRoot, today, windowDays);
  }

  // 结论收紧:三个板块各限量 BUILD_CAP 条 build(列表已按强度排序,留最强的)
  capBuilds(data.apps, (a) => `付费/畅销榜在榜 ${a.days} 天,证据强度排在本窗口"建议做"名额之外——继续观察`);
  capBuilds(data.arbitrage, (a) => `可执行度 ${a.best_score}/10 且命中 ${a.days} 天,排在本窗口"建议做"名额之外——先做关键词验证`);
  capBuilds(data.web, (a) => `证据强度排在本窗口"建议做"名额之外——继续观察`);

  const verdicts = {};
  for (const a of data.apps) verdicts[`app:${a.id}`] = { v: a.verdict, why: a.why };
  for (const a of data.arbitrage) verdicts[`arb:${a.id}`] = { v: a.verdict, why: a.why };
  for (const a of data.web) verdicts[`web:${a.source}:${a.external_id}`] = { v: a.verdict, why: a.why };

  const out = {
    generated_at: new Date().toISOString(),
    as_of: today,
    window_days: windowDays,
    source,
    verdict_label: VERDICT_LABEL,
    verdicts,
    apps: data.apps.slice(0, 50),
    web: data.web.slice(0, 50),
    arbitrage: data.arbitrage.slice(0, 40),
    tips: data.tips,
  };
  await writeFile(join(dataRoot, "insights.json"), JSON.stringify(out, null, 1));
  const count = (v) => Object.values(verdicts).filter((x) => x.v === v).length;
  return {
    source,
    // verdicts/verdict_label 必须随返回值带出去:writeReport/周报的结论列读的是内存对象,
    // 不是磁盘上的 insights.json(2026-09-10 复盘:漏带导致日更报告结论列恒为空)
    verdicts,
    verdict_label: VERDICT_LABEL,
    apps: out.apps.length,
    web: out.web.length,
    arbitrage: out.arbitrage.length,
    tips: data.tips.length,
    build: count("build"),
    watch: count("watch"),
  };
}
