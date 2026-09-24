// VibeWorthy 官网数据逻辑：平台（iOS App / Web 产品）× 信号（新动态 / 赚钱信号 / 搬运机会）两级导航
// + 分类/地区筛选 + 搜索 + 站内详情弹窗
const $ = (s) => document.querySelector(s);
const setText = (s, v) => { const el = document.querySelector(s); if (el) el.textContent = v; };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const storeUrl = (a) => a.url || `https://apps.apple.com/${a.region || "us"}/app/id${a.id}`;
const jf = (u, opts) => fetch(u, opts).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`); return r.json(); });
// 每日更新但 URL 不变的文件（日期清单/结论层/月榜镜像）：强制不走浏览器缓存，
// 否则用户可能读到昨天的数据、或对已不存在/尚不存在的文件发请求
const NO_STORE = { cache: "no-store" };

const CHART_NAMES = { grossing: "畅销榜", paid: "付费榜", free: "免费榜" };
const rankText = (a) => {
  const label = REGION_MAP[a.region]?.label ?? (a.region || "").toUpperCase();
  const extra = a.region_count > 1 ? ` ·另${a.region_count - 1}区` : "";
  return `${label} ${CHART_NAMES[a.chart] || a.chart || ""} #${a.rank ?? "?"}${extra}`.trim();
};

function ageHtml(a) {
  if (a.age_days == null) return "";
  if (a.brand_new) return `<span class="tag new">🆕 ${a.age_days}天</span>`;
  if (a.freshly_verified) return `<span class="tag fresh">🔥 ${a.age_days}天</span>`;
  return `<span class="rank">${a.age_days}天</span>`;
}
const indieHtml = (a) => (a.is_indie ? `<span class="tag indie">疑似 indie</span>` : "");

// 结论层(insights.json 由管道在库上聚合后落为静态文件):build→★ 建议做,watch→△ 继续观察
let VERDICTS = null; // { "app:<id>": {v, why}, ... }
const VERDICT_LABEL = { build: "建议做", watch: "继续观察" };
function verdictChip(key) {
  const v = VERDICTS?.[key];
  if (!v || v.v === "skip") return "";
  return `<span class="tag ${v.v}" title="${esc(v.why ?? "")}">${v.v === "build" ? "★" : "△"} ${VERDICT_LABEL[v.v]}</span>`;
}

// 证据前置：结论层的 why（管道聚合出的最强数字证据，如"付费榜连续 11 天在榜，最好 #3"）
// 直接平铺在行内——首屏扫一眼就能看到每条信号的硬证据，不再只藏在 chip 的 tooltip 里
function evidenceHtml(a) {
  const v = VERDICTS?.[verdictKey(a)];
  if (!v || v.v === "skip" || !v.why) return "";
  return `<div class="c-evi ${esc(v.v)}">${esc(v.why)}</div>`;
}

// 源健康度（index.json 的 health 字段，管道自检落盘）：某源当天没抓到时，
// 前端必须说"是源故障"而不是让用户把空板块读成"今天没有信号"。
// 展示名与 pipeline/run-all.mjs 的 HEALTH_NAMES 同一份语义，改动需两边同步。
const HEALTH_NAMES = {
  charts: "App 榜单", arbitrage: "搬运机会", show_hn: "Show HN", trustmrr: "TrustMRR",
  indiehackers: "Indie Hackers", producthunt: "Product Hunt", tips: "打赏扫描",
  wxyx: "微信小游戏", hotwords: "抖音热词", wxyx_douyin: "抖音月榜",
  db: "历史入库", insights: "结论层", seo: "SEO 页面",
};
function showHealthBanner(health, latestDate) {
  if (!health || health.date !== latestDate) return;
  const bad = Object.entries(health.sources ?? {})
    .filter(([, s]) => s.ok === false && !/未启用/.test(s.error ?? ""))
    .map(([k]) => HEALTH_NAMES[k] ?? k);
  if (!bad.length) return;
  const host = document.getElementById("stats");
  if (!host) return;
  const div = document.createElement("div");
  div.className = "health-note";
  div.setAttribute("role", "status");
  div.textContent = `⚠️ ${health.date} 有数据源未抓到：${bad.join("、")}。当天对应板块为空是源故障，不代表没有信号。`;
  host.insertAdjacentElement("beforebegin", div);
}

let dates = [];
let SOURCES = {}; // 各可选源的首现日期（index.json），用于跳过该日期尚不存在的文件请求
let regions = []; // [{cc, label}]，来自 data/index.json
let idx = -1;
let dayData = null; // { items, hasYoungScan, entrantCount, hasWeb }
let platform = "app"; // app | web，页面结构默认 iOS App
let sig = "all"; // 平台内信号标签：all | new | money | (app) arb
let home = localStorage.getItem("vw_home") || "cn"; // 我的市场，搬运机会的方向以此为准
let hideBrand = localStorage.getItem("vw_hidebrand") !== "0"; // 隐藏知名公司产品（默认开）
let region = "all";
let cat = "all"; // all | app | game
let query = "";
let lastFocused = null; // 弹窗打开前的焦点元素，关闭后还原
const REGION_MAP = {};

// URL 参数可预置平台（便于分享/预览），如 ?platform=web&sig=money
{
  const p = new URLSearchParams(location.search);
  if (p.get("platform") === "app" || p.get("platform") === "web" || p.get("platform") === "mini") platform = p.get("platform");
  else {
    const saved = localStorage.getItem("vw_platform"); // URL 未指定时恢复上次选择
    if (saved === "app" || saved === "web" || saved === "mini") platform = saved;
  }
  sig = p.get("sig") || "all";
}

function ageOf(a) { return a.age_days ?? 9999; }

async function loadDay(date) {
  // 可选源清单（index.json 的 sources = 各文件首现日期）：该日期尚无此文件就不发请求，
  // 避免 404 噪音（各源是分批上线的）——比"请求了再 catch"更干净
  const has = (key) => !SOURCES[key] || date >= SOURCES[key];
  const opt = (key, file, fallback = null) => (has(key) ? jf(`data/${date}/${file}`).catch(() => fallback) : Promise.resolve(fallback));
  const [ne, arb, hn, tm, ih, ph, wx, dyRaw, hw] = await Promise.all([
    jf(`data/${date}/new-entrants.json`),
    opt("arbitrage", "arbitrage.json", { candidates: [] }),
    opt("show-hn", "show-hn.json"),
    opt("trustmrr", "trustmrr.json"),
    opt("indiehackers", "indiehackers.json"),
    opt("producthunt", "producthunt.json"),
    opt("wxyx", "wxyx.json"),
    // 抖音小游戏月榜（月更）：快照只落在当月某一天，优先读根目录镜像（由管道每日同步），
    // 旧数据日期无镜像时回退按日目录
    jf("data/douyin-month.json", NO_STORE).catch(() => opt("wxyx-douyin", "wxyx-douyin.json")),
    opt("hotwords", "hotwords.json"),
  ]);
  // 月榜快照没落在该日期 → 视为无数据（翻看更早日期时不显示"当时还没抓到"的月榜）。
  // 按日目录回退的旧文件无 snapshot_date，天然只属于该日期，直接放行。
  const dy = dyRaw && (!dyRaw.snapshot_date || dyRaw.snapshot_date <= date) ? dyRaw : null;
  const entrants = ne.new_entrants ?? [];
  // 优先用跨区去重名单（同一 App 多区在榜只算一款）；旧日期无此字段则回退原始名单
  const young = ne.young_deduped ?? ne.young_on_charts ?? [];
  const hasYoungScan = (ne.young_on_charts ?? []).length > 0;
  const youngIds = new Set(young.map((a) => `${a.region}:${a.id}`));

  const items = [];
  for (const a of young.filter((x) => x.brand_new)) items.push({ type: "new", ...a });
  for (const a of [
    ...young.filter((x) => !x.brand_new),
    ...entrants.filter((x) => x.freshly_verified && !x.brand_new && !youngIds.has(`${x.region}:${x.id}`)),
  ]) items.push({ type: "fresh", ...a });
  for (const r of (arb.candidates ?? []).filter((x) => x.arbitrage_hint)) {
    const src = r.source_region ?? (r.regions?.us?.available ? "us" : "cn");
    // App 已上架的所有区域 → 一行可点的区域链接
    const links = Object.entries(r.regions ?? {})
      .filter(([, v]) => v.available === true)
      .map(([cc]) => cc);
    // available 三态原样保留：lookup 失败（null）不等于未上架，directionOf/missingOf 只认 === false
    const avail = Object.fromEntries(Object.entries(r.regions ?? {}).map(([cc, v]) => [cc, v.available]));
    items.push({
      type: "arb", id: r.id, name: r.name, developer: r.developer, category: r.category,
      region: src, chart: "",
      rank: null, age_days: r.age_days, brand_new: false, freshly_verified: false,
      evidence: r.regions?.[src]?.evidence ?? "",
      links,
      avail,
      missing: r.missing_regions ?? [],
      is_game: r.is_game ?? null,
      is_indie: r.is_indie ?? null,
      direction: r.direction ?? "cross",
      cn_similar: r.cn_similar ?? null,
      score: r.score ?? 0,
    });
  }
  // Web 源（region 固定 "web"：只在网页平台展示，无区域属性）
  const daysAgo = (iso) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)) : null);
  for (const h of hn?.items ?? []) {
    items.push({
      type: "showhn", id: `hn-${h.id}`, name: h.name,
      developer: h.author ? `@${h.author}` : null,
      category: "Web", region: "web", url: h.url,
      points: h.points, comments: h.comments, hn_url: h.hn_url,
      age_days: daysAgo(h.created_at),
    });
  }
  const tmItem = (s) => ({
    type: "webrev", id: `tm-${s.slug}`, name: s.name,
    developer: null, category: s.category ?? "Web 产品", region: "web", url: s.url,
    revenue_last30d: s.revenue_last30d, on_sale: s.on_sale ?? false,
    revenue_delta: s.revenue_delta ?? null,
    prev_revenue_last30d: s.prev_revenue_last30d ?? null,
  });
  for (const s of tm?.signals?.new_faces ?? []) items.push(tmItem(s));
  for (const s of tm?.signals?.revenue_movers ?? []) items.push(tmItem(s));
  // Web 动态：Indie Hackers（自报收入新面孔）+ Product Hunt（新 launch），非验证档
  // money=true 表示自报收入 ≥ $100/mo，进「赚钱信号 · 自报」档；否则进「新动态」
  for (const s of ih?.signals?.new_faces ?? []) {
    items.push({
      type: "webopen", id: `ih-${s.slug}`, name: s.name, source: "indiehackers",
      sourceLabel: "Indie Hackers", url: s.url, tagline: s.tagline,
      revenue_monthly: s.revenue_monthly, verified: false,
      money: (s.revenue_monthly ?? 0) >= 100,
    });
  }
  for (const p of ph?.items ?? []) {
    items.push({
      type: "webopen", id: `ph-${p.id}`, name: p.name, source: "producthunt",
      sourceLabel: "Product Hunt", url: p.url, tagline: p.tagline, published: p.published,
      money: false,
    });
  }
  // 小游戏（管道 E）：微信畅销榜/新游榜（应用宝官方）+ 抖音月榜 + 抖音游戏热词
  // list 决定来源（bestsell/newgame/douyin/hotword），wx_kind 决定信号视图：
  // 「全部」的榜单组显示 bestsell/douyin/hotword 全量，「新动态」「赚钱信号」按 kind 过滤子集
  const wxItem = (g, list, kind, srcLabel, rankLabel) => ({
    type: "wxgame", id: `wx-${g.pkg_name ?? g.name}`, name: g.name,
    developer: g.developer ?? null, url: g.url ?? null,
    icon: g.icon ?? null, pkg: g.pkg_name ?? null,
    rank: g.rank ?? null, rank_delta: g.rank_delta ?? null, is_new: !!g.is_new,
    list, srcLabel, rankLabel, wx_kind: kind,
  });
  const bsPkgs = new Set();
  for (const g of wx?.bestsell ?? []) {
    bsPkgs.add(g.pkg_name);
    const kind = g.is_new ? "new" : (g.rank_delta ?? 0) >= 5 ? "money" : "board";
    items.push(wxItem(g, "bestsell", kind, "微信畅销榜", `畅销榜 #${g.rank}`));
  }
  // 新游榜与畅销榜重叠的游戏只展示一次（畅销榜优先），避免「新动态」里同一款出现两行
  for (const g of (wx?.new_games ?? []).filter((x) => x.is_new && !bsPkgs.has(x.pkg_name))) {
    items.push(wxItem(g, "newgame", "new", "微信新游榜", `新游榜 #${g.rank}`));
  }
  if (dy) {
    (dy.top10 ?? []).forEach((name, i) => {
      items.push(wxItem({ pkg_name: `dy-${dy.month}-${i}`, name, url: dy.article_url, rank: i + 1 }, "douyin", "board", "抖音月榜", `抖音月榜 #${i + 1}`));
    });
  }
  // 抖音游戏相关热词：全站热榜中浮出的游戏/小游戏词 = 选题风向信号
  for (const w of (hw?.words ?? []).filter((x) => x.is_game_related)) {
    items.push({
      type: "wxgame", id: `wx-hw-${w.rank}`, name: w.word, developer: null, list: "hotword",
      url: `https://www.douyin.com/search/${encodeURIComponent(w.word ?? "")}`,
      rank: w.rank, rank_delta: null, is_new: false,
      srcLabel: "抖音热词", rankLabel: `热榜 #${w.rank}`, wx_kind: "board",
      hotValue: w.hot_value,
    });
  }
  return { items, hasYoungScan: (ne.young_on_charts ?? []).length > 0, entrantCount: entrants.length, hasWeb: !!(hn || tm || ih || ph), hasWxyx: !!wx, hasWxBaseline: !!(wx?.compared_against), douyin: dy };
}

const homeLabel = () => REGION_MAP[home]?.label ?? home.toUpperCase();

// 方向以“我的市场”为准动态判定（管道里存的 direction 只是管道默认视角的参考）
function directionOf(a) {
  if (a.type !== "arb") return null;
  if (a.avail) {
    if (a.avail[home] === false) return "in";
    if (a.region === home) return "out";
    return "cross";
  }
  return a.direction ?? "cross";
}
const missingOf = (a) => (a.missing?.length ? a.missing : Object.entries(a.avail ?? {}).filter(([, v]) => v === false).map(([cc]) => cc));

// 与管道同口径的可执行度评分，但方向分按我的市场重算
function scoreOf(a, dir) {
  let s = 0;
  if (a.is_game === false) s += 2; else if (a.is_game == null) s += 1;
  if (a.is_indie === true) s += 2;
  if (a.age_days != null && a.age_days <= 30) s += 1;
  const rk = Number((a.evidence ?? "").match(/#(\d+)/)?.[1]);
  if (rk && rk <= 50) s += 1;
  if (rk && rk <= 20) s += 1;
  const missingCount = missingOf(a).length;
  if (dir === "in" || dir === "out") s += missingCount === 1 ? 3 : 2; else s += 1;
  return Math.min(10, s);
}

function hintOf(a, dir) {
  const missingNames = missingOf(a).map((cc) => REGION_MAP[cc]?.label ?? cc).join("/");
  const srcLabel = REGION_MAP[a.region]?.label ?? (a.region || "").toUpperCase();
  if (dir === "in") {
    const note = home === "cn" && a.is_game === true ? "（游戏进国需版号，难度高）" : "";
    return `搬进${homeLabel()}候选${note}：${srcLabel}区在榜，未上架：${missingNames}`;
  }
  if (dir === "out") return `搬出${homeLabel()}候选：${homeLabel()}区在榜，未上架：${missingNames}`;
  return `跨区机会：${srcLabel}区在榜，未上架：${missingNames}`;
}

function rowHtml(a) {
  if (a.type === "wxgame") {
    const delta = a.is_new
      ? `<span class="tag new">🆕 新进</span>`
      : a.rank_delta != null && a.rank_delta > 0
        ? `<span class="tag fresh">↑${a.rank_delta}</span>`
        : a.rank_delta != null && a.rank_delta < 0
          ? `<span class="tag nothing">↓${-a.rank_delta}</span>`
          : "";
    const hot = a.hotValue != null ? ` · 热度 ${a.hotValue.toLocaleString("en-US")}` : "";
    return `<div class="row" data-region="web" data-item="${esc(a.id)}">
      <div class="c-app"><a href="${esc(a.url ?? "#")}" target="_blank" rel="noopener" title="${esc(a.name)} — 站内查看详情">${esc(a.name)}</a>${verdictChip(`web:wxyx:${a.id.slice(3)}`)}${delta}<span class="tag self">${esc(a.srcLabel)}</span></div>
      <div class="c-cat">小游戏</div>
      <div class="c-dev" title="${esc(a.developer ?? "-")}">${esc(a.developer ?? "-")}</div>
      <div class="c-rank">${esc(a.rankLabel ?? "")}${hot}</div>
      <div class="c-age"></div>
    </div>`;
  }
  if (a.type === "showhn") {
    return `<div class="row" data-region="web" data-item="${esc(a.id)}">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener" title="${esc(a.name)} — 站内查看详情">${esc(a.name)}</a>${verdictChip(`web:show_hn:${a.id.slice(3)}`)}<span class="tag hn">Show HN</span></div>
      <div class="c-cat">Web</div>
      <div class="c-dev" title="${esc(a.developer ?? "—")}">${esc(a.developer ?? "-")}</div>
      <div class="c-rank">${a.points ?? 0} 分 · ${a.comments ?? 0} 评</div>
      <div class="c-age">${ageHtml(a)}</div>
      ${evidenceHtml(a)}
    </div>`;
  }
  if (a.type === "webrev") {
    const rev = a.revenue_last30d != null ? `$${Math.round(a.revenue_last30d).toLocaleString("en-US")}` : "-";
    const move = a.revenue_delta != null
      ? `<span class="tag ${a.revenue_delta >= 0 ? "fresh" : "nothing"}">${a.revenue_delta >= 0 ? "+" : ""}${Math.round(a.revenue_delta * 100)}%</span>`
      : "";
    return `<div class="row" data-region="web" data-item="${esc(a.id)}">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener" title="${esc(a.name)} — 站内查看详情">${esc(a.name)}</a>${verdictChip(`web:trustmrr:${a.id.slice(3)}`)}${move}<span class="tag verified">✔ 验证收入</span>${a.on_sale ? `<span class="tag sale">出售中</span>` : ""}</div>
      <div class="c-cat" title="${esc(a.category ?? "Web 产品")}">${esc(a.category ?? "Web 产品")}</div>
      <div class="c-dev" title="收入经支付渠道验证（数据源 TrustMRR）">TrustMRR</div>
      <div class="c-rank${a.revenue_last30d != null ? " money" : ""}">近30天 ${rev}</div>
      <div class="c-age"></div>
      ${evidenceHtml(a)}
    </div>`;
  }
  if (a.type === "webopen") {
    const rev = a.revenue_monthly != null ? `自报 $${Math.round(a.revenue_monthly).toLocaleString("en-US")}/mo` : (a.source === "indiehackers" ? "自报收入未知" : "");
    const pub = a.published ? a.published.slice(0, 10) : "";
    return `<div class="row" data-region="web" data-item="${esc(a.id)}">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener" title="${esc(a.name)} — 站内查看详情">${esc(a.name)}</a>${verdictChip(`web:${a.source}:${a.id.slice(3)}`)}<span class="tag ${a.source === "producthunt" ? "hn" : "self"}">${esc(a.sourceLabel)}</span></div>
      <div class="c-cat">Web</div>
      <div class="c-dev" title="${pub || "-"}">${pub || "-"}</div>
      <div class="c-rank">${esc(a.tagline ?? "")}${rev ? ` <span class="tag money">${esc(rev)}</span>` : ""}</div>
      <div class="c-age"></div>
      ${evidenceHtml(a)}
    </div>`;
  }
  if (a.type === "arb") {
    const dir = directionOf(a);
    const score = scoreOf(a, dir);
    const regionLinks = (a.links ?? [])
      .map((cc) => `<a class="region-link" href="https://apps.apple.com/${cc}/app/id${esc(a.id)}" target="_blank" rel="noopener">${esc(REGION_MAP[cc]?.label ?? cc)}</a>`)
      .join(" ");
    // 克隆检测 v1：进国候选附国区“疑似同类”（本土克隆或竞品，需人工复核）
    const similar = dir === "in" && Array.isArray(a.cn_similar) ? a.cn_similar : [];
    const similarLinks = similar.length
      ? `<span class="region-links">国区疑似同类：${similar.map((s) =>
          `<a href="${esc(s.url ?? `https://apps.apple.com/cn/app/id${s.id}`)}" target="_blank" rel="noopener" title="${esc(s.developer ?? "")}">${esc(s.name)}</a>`).join("、")}</span>`
      : "";
    const dirTag = dir === "in" ? `<span class="tag fresh">搬进${homeLabel()}</span>` : dir === "out" ? `<span class="tag new">搬出${homeLabel()}</span>` : `<span class="tag self">跨区</span>`;
    return `<div class="row" data-id="${esc(a.id)}" data-region="${esc(a.region || "us")}">
      <div class="c-app"><a href="https://apps.apple.com/${esc(a.region || "us")}/app/id${esc(a.id)}" target="_blank" rel="noopener" title="${esc(a.name)}">${esc(a.name)}</a> ${gameTag(a)} ${brandTag(a)} ${indieHtml(a)}${verdictChip(`arb:${a.id}`)}<span class="score-chip" title="可执行度：应用>游戏，indie/年轻/榜位强加分，单一市场空缺加分">可执行 ${score}</span></div>
      <div class="c-cat" title="${esc(a.category ?? "-")}">${esc(a.category ?? "-")}</div>
      <div class="c-dev" title="${esc(a.developer ?? "-")}">${esc(a.developer ?? "-")}</div>
      <div class="c-rank">${esc(a.evidence)}</div>
      <div class="c-age">${dirTag}</div>
      <div class="c-hint ${dir === "out" ? "cn" : ""}">${esc(hintOf(a, dir))}${similarLinks}${regionLinks ? `<span class="region-links">已上架：${regionLinks}</span>` : ""}</div>
    </div>`;
  }
  return `<div class="row" data-id="${esc(a.id)}" data-region="${esc(a.region || "us")}">
    <div class="c-app"><a href="${esc(storeUrl(a))}" target="_blank" rel="noopener" title="${esc(a.name)}">${esc(a.name)}</a> ${gameTag(a)} ${brandTag(a)} ${indieHtml(a)}${verdictChip(`app:${a.id}`)}</div>
    <div class="c-cat" title="${esc(a.category ?? "-")}">${esc(a.category ?? "-")}</div>
    <div class="c-dev" title="${esc(a.developer ?? "-")}">${esc(a.developer ?? "-")}</div>
    <div class="c-rank">${esc(rankText(a))}</div>
    <div class="c-age">${ageHtml(a)}</div>
    ${evidenceHtml(a)}
  </div>`;
}

const gameTag = (a) => (a.is_game === true ? `<span class="tag game">游戏</span>` : "");
const brandTag = (a) => (a.tier === "brand" ? `<span class="tag game">知名公司</span>` : "");

// ===== 平台 × 信号 → 渲染分组（每组：标题 / 说明 / 匹配 / 排序 / 空态文案） =====
const SIG_TABS = {
  app: [["all", "全部"], ["new", "新动态"], ["money", "赚钱信号"], ["arb", "搬运机会"]],
  web: [["all", "全部"], ["new", "新动态"], ["money", "赚钱信号"]],
  mini: [["all", "全部"], ["new", "新动态"], ["money", "赚钱信号"]],
};
function groupsOf() {
  if (platform === "web") {
    if (sig === "money") return ["webrev", "wxmoney"];
    if (sig === "new") return ["wxnew", "webnews"];
    return ["webnews", "webrev", "webself"]; // 小游戏完整榜单在「小游戏」平台看，这里只留信号子集
  }
  if (platform === "mini") return sig === "money" ? ["wxmoney"] : sig === "new" ? ["wxnew"] : ["wxboard"];
  return sig === "all" ? ["new", "fresh", "arb"] : sig === "new" ? ["new"] : sig === "money" ? ["fresh"] : ["arb"];
}

const MATCH = {
  new: (a) => a.type === "new",
  fresh: (a) => a.type === "fresh",
  arb: (a) => a.type === "arb",
  webnews: (a) => a.type === "showhn" || (a.type === "webopen" && !a.money),
  webrev: (a) => a.type === "webrev",
  webself: (a) => a.type === "webopen" && a.money === true,
  // 小游戏（管道 E）：board=榜单全量（微信畅销榜 + 抖音月榜 + 抖音游戏热词），new=新进榜，money=跃升 ≥5
  wxboard: (a) => a.type === "wxgame" && a.list !== "newgame",
  wxnew: (a) => a.type === "wxgame" && a.wx_kind === "new",
  wxmoney: (a) => a.type === "wxgame" && a.wx_kind === "money",
};
const SORTS = {
  new: (x, y) => ageOf(x) - ageOf(y),
  fresh: (x, y) => ageOf(x) - ageOf(y),
  arb: (x, y) => scoreOf(y, directionOf(y)) - scoreOf(x, directionOf(x)),
  webnews: (x, y) => {
    const k = (o) => o.revenue_monthly ?? o.points ?? -1;
    if (k(y) !== k(x)) return k(y) - k(x);
    return (y.published ?? "").localeCompare(x.published ?? "");
  },
  webrev: (x, y) => (y.revenue_last30d ?? -1) - (x.revenue_last30d ?? -1),
  webself: (x, y) => (y.revenue_monthly ?? -1) - (x.revenue_monthly ?? -1),
  wxboard: (x, y) => {
    const p = (o) => (o.list === "bestsell" ? 0 : o.list === "douyin" ? 1 : 2); // 微信榜 → 抖音月榜 → 抖音热词
    if (p(x) !== p(y)) return p(x) - p(y);
    return (x.rank ?? 999) - (y.rank ?? 999);
  },
  wxnew: (x, y) => {
    const p = (o) => (o.list === "bestsell" ? 0 : 1); // 畅销榜新进在前，新游榜面孔在后
    if (p(x) !== p(y)) return p(x) - p(y);
    return (x.rank ?? 999) - (y.rank ?? 999);
  },
  wxmoney: (x, y) => (x.rank ?? 999) - (y.rank ?? 999),
};
const GROUP_META = {
  new: { title: "新 App 冲榜", cls: "n-new", desc: "今日在榜且上架 ≤30 天", empty: "今日无" },
  fresh: { title: "被验证的赚钱信号", cls: "n-fresh", desc: "在榜且上架 31-90 天，上榜即用户用钱投票", empty: "今日无" },
  arb: { title: "搬运机会", cls: "n-arb", desc: "按当日可执行度排序，动手前需人工复核", empty: "今日无命中" },
  webnews: { title: "新发布 · 社区自荐", cls: "n-new", desc: "Product Hunt / Show HN / Indie Hackers 新面孔（热度 ≠ 收入）", empty: "当日未抓取或无新发布" },
  webrev: { title: "验证收入 · TrustMRR", cls: "n-fresh", desc: "收入经支付渠道验证（摘要引用原站），按近30天收入排", empty: "当日未抓取或无" },
  webself: { title: "自报收入 · 新面孔", cls: "n-new", desc: "Indie Hackers 自报（未验证）≥ $100/mo，按自报收入排", empty: "当日无 ≥$100/mo 的自报新面孔" },
  wxboard: { title: "小游戏排行 · 微信畅销榜", cls: "n-fresh", desc: "应用宝官方榜（收入排名代理）+ 抖音月榜 + 抖音游戏热词，按排名排", empty: "当日未抓取或无" },
  wxnew: { title: "小游戏 · 新进榜", cls: "n-new", desc: "新进微信畅销榜 / 新游榜新面孔（应用宝官方）", empty: "当日无新进榜" },
  wxmoney: { title: "小游戏 · 收入跃升", cls: "n-fresh", desc: "微信畅销榜单日跃升 ≥5 名（收入上升信号，估算口径）", empty: "今日无跃升 ≥5 名的游戏" },
};

function filtered(g) {
  if (!dayData) return [];
  const q = query.trim().toLowerCase();
  const isAppGroup = g === "new" || g === "fresh" || g === "arb"; // 分类/地区筛选只作用于 App 组
  return dayData.items
    .filter(MATCH[g])
    .filter((a) => !(hideBrand && a.tier === "brand")) // 知名公司上榜没有参考价值，默认隐藏
    .filter((a) => !isAppGroup || region === "all" || a.region === region)
    .filter((a) => !isAppGroup || cat === "all" || (cat === "game" ? a.is_game === true : a.is_game === false))
    // 搜索：App 与 Web 都能搜（Web 条目还搜摘要 tagline）
    .filter((x) => !q || [x.name, x.developer, x.category, x.tagline].some((f) => (f || "").toString().toLowerCase().includes(q)))
    .sort(SORTS[g]);
}

function renderTabs() {
  const tabs = $("#tabs");
  if (!tabs) return;
  tabs.innerHTML = SIG_TABS[platform].map(([k, label]) =>
    `<button data-sig="${k}"${k === sig ? ' class="on"' : ""}>${label}</button>`).join("");
}

function renderList() {
  const el = $("#list");
  const hl = homeLabel();
  if (!dayData) { el.innerHTML = `<div class="loading-note">加载中…</div>`; return; }
  let html = "";
  if (platform === "app" && !dayData.hasYoungScan) {
    html += `<div class="day-note">该日为旧版管道数据，年轻 App 扫描未运行（09-03 起上线），仅展示搬运机会。</div>`;
  } else if (platform === "web" && !dayData.hasWeb) {
    html += `<div class="day-note">该日未抓取 Web 源（Show HN / TrustMRR / Indie Hackers / Product Hunt 自 09-03 起），切换到「iOS App」查看 App Store 数据。</div>`;
  } else if (platform === "mini" && !dayData.hasWxyx) {
    html += `<div class="day-note">该日未抓取小游戏源（微信双榜 / 抖音热词自 09-08 起），切换其他平台查看更多数据。</div>`;
  } else if (platform === "mini" && !dayData.hasWxBaseline) {
    html += `<div class="day-note">首日基线：今日在榜游戏全部记为「新进榜」；从明天起有对比基准，「新动态」只显示真正的新面孔（每天通常 0–3 款），与「排行榜」自然区分。</div>`;
  }
  for (const g of groupsOf()) {
    const rows = filtered(g);
    const meta = GROUP_META[g];
    let desc = meta.desc;
    if (g === "arb") {
      const nin = rows.filter((x) => directionOf(x) === "in").length;
      const nout = rows.filter((x) => directionOf(x) === "out").length;
      desc += ` · 搬进${hl} ${nin} / 搬出${hl} ${nout}`;
    }
    html += `<div class="list-head"><b class="${meta.cls}">${esc(meta.title)}</b><span>${esc(desc)} · ${rows.length}</span></div>`;
    if (sig === "arb" && cat === "app") {
      html += `<div class="day-note">已默认只看应用${home === "cn" ? "：游戏进国需版号，难度完全不同。点上方「游戏」筛选可切换。" : "。"}</div>`;
    }
    if (!rows.length) { html += `<div class="empty-block">${meta.empty}</div>`; continue; }
    // 分层：★建议做 / △继续观察 正常展示；仅记录（skip 或无结论）默认折叠——
    // 低信号条目不该与最强信号占同等注意力。整组都无结论时平铺（小游戏榜单等参考型板块）。
    const tiers = { build: [], watch: [], rest: [] };
    for (const r of rows) {
      const v = verdictOf(r);
      (v === "build" ? tiers.build : v === "watch" ? tiers.watch : tiers.rest).push(r);
    }
    const main = [...tiers.build, ...tiers.watch];
    if (main.length) {
      html += main.map(rowHtml).join("");
      if (tiers.rest.length) {
        html += `<details class="tier-rest"><summary>另有 ${tiers.rest.length} 条未达观察线（单日尖峰 / 信号弱，仅记录）</summary>${tiers.rest.map(rowHtml).join("")}</details>`;
      }
    } else if (rows.length > 12) {
      html += rows.slice(0, 12).map(rowHtml).join("");
      html += `<details class="tier-rest"><summary>其余 ${rows.length - 12} 条</summary>${rows.slice(12).map(rowHtml).join("")}</details>`;
    } else {
      html += rows.map(rowHtml).join("");
    }
  }
  el.innerHTML = html;
}

// 首屏大盘数字：当日全量口径——只排除大厂（对选品无意义），不随地区/分类/搜索变动。
// 它讲的是"今天市场发生了什么"的规模感，行数口径与日报/SEO 摘要一致；筛选是下方列表的事
function renderStats() {
  if (!dayData) return;
  const hl = homeLabel();
  const count = (g) => dayData.items.filter((a) => MATCH[g](a) && !(hideBrand && a.tier === "brand")).length;
  if (platform === "mini") {
    setText("#statNew", count("wxnew")); setText("#statNewLabel", "新进榜");
    setText("#statFresh", count("wxmoney")); setText("#statFreshLabel", "收入跃升");
    const board = dayData.items.filter((a) => MATCH.wxboard(a));
    setText("#statIn", board.filter((a) => a.list === "bestsell").length); setText("#statInLabel", "微信在榜");
    setText("#statOut", board.filter((a) => a.list === "hotword").length); setText("#statOutLabel", "游戏热词");
  } else if (platform === "web") {
    setText("#statNew", count("webnews")); setText("#statNewLabel", "新发布");
    setText("#statFresh", count("webrev")); setText("#statFreshLabel", "验证收入");
    setText("#statIn", count("webself")); setText("#statInLabel", "自报收入");
    setText("#statOut", dayData.items.filter((a) => MATCH.webrev(a) && a.on_sale).length); setText("#statOutLabel", "出售中");
  } else {
    const arb = dayData.items.filter((a) => MATCH.arb(a) && !(hideBrand && a.tier === "brand"));
    setText("#statNew", count("new")); setText("#statNewLabel", "新 App 冲榜");
    setText("#statFresh", count("fresh")); setText("#statFreshLabel", "赚钱信号");
    setText("#statIn", arb.filter((a) => directionOf(a) === "in").length); setText("#statInLabel", `搬进${hl}`);
    setText("#statOut", arb.filter((a) => directionOf(a) === "out").length); setText("#statOutLabel", `搬出${hl}`);
  }
}

// 判定键：各类条目在 insights.verdicts 里的 key（与 verdictChip 同口径）
function verdictKey(a) {
  if (a.type === "arb") return `arb:${a.id}`;
  if (a.type === "new" || a.type === "fresh") return `app:${a.id}`;
  if (a.type === "wxgame") return `web:wxyx:${a.id.slice(3)}`;
  if (a.type === "showhn") return `web:show_hn:${a.id.slice(3)}`;
  if (a.type === "webrev") return `web:trustmrr:${a.id.slice(3)}`;
  if (a.type === "webopen") return `web:${a.source}:${a.id.slice(3)}`;
  return null;
}
const verdictOf = (a) => VERDICTS?.[verdictKey(a)]?.v ?? null;

// 今日精选：判定层里最强的几条（★ 优先），首屏直接给结论而不是让用户去 10 屏列表里捞
const FEATURE_GROUPS = {
  app: ["new", "fresh", "arb"],
  web: ["webrev", "webself", "webnews"],
  mini: ["wxmoney", "wxboard"],
};
function featuredItems() {
  if (!dayData) return [];
  // 跨分组去重：同一款游戏可能同时命中「收入跃升」与「榜单」两组
  const seen = new Set();
  const pool = (FEATURE_GROUPS[platform] ?? [])
    .flatMap((g) => filtered(g))
    .filter((a) => {
      const k = `${a.type}:${a.id}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const weight = (a) => (verdictOf(a) === "build" ? 2 : verdictOf(a) === "watch" ? 1 : 0);
  return pool
    .map((a) => ({
      a, w: weight(a),
      // 同级排序：搬运机会按可执行度；小游戏优先变化信号（跃升/新进榜 > 静态在榜）；
      // 其余按越年轻越前（ageOf 越小越新）
      tie: a.type === "arb" ? scoreOf(a, directionOf(a))
        : a.type === "wxgame" ? (a.rank_delta ?? 0) * 10 + (a.is_new || a.list === "newgame" ? 50 : 0)
        : -(ageOf(a) ?? 999),
    }))
    .filter((o) => o.w > 0)
    .sort((x, y) => y.w - x.w || y.tie - x.tie)
    .slice(0, 5)
    .map((o) => o.a);
}

function featMeta(a) {
  // arb 卡 meta 要短（完整 hint 放在 why/详情里），否则长文本把卡片结构撑乱
  if (a.type === "arb") {
    const miss = missingOf(a);
    const missLabel = miss.length && miss.length <= 2
      ? miss.map((cc) => REGION_MAP[cc]?.label ?? cc).join("/")
      : miss.length ? `${miss.length} 个区` : "—";
    const src = REGION_MAP[a.region]?.label ?? (a.region || "").toUpperCase();
    return `${src}区在榜 · 未上架 ${missLabel} · 可执行 ${scoreOf(a, directionOf(a))}`;
  }
  if (a.type === "webrev") return `近30天 $${Math.round(a.revenue_last30d || 0).toLocaleString("en-US")} · TrustMRR 验证`;
  if (a.type === "webopen") return `${esc(a.sourceLabel ?? "")}${a.revenue_monthly != null ? ` · 自报 $${Math.round(a.revenue_monthly).toLocaleString("en-US")}/mo` : ""}`;
  if (a.type === "wxgame") return `${esc(a.rankLabel ?? "")}${a.is_new ? " · 🆕 新进" : a.rank_delta != null && a.rank_delta > 0 ? ` · ↑${a.rank_delta}` : ""}`;
  if (a.type === "showhn") return `${a.points ?? 0} 分 · ${a.comments ?? 0} 评`;
  return `${esc(rankText(a))}${a.age_days != null ? ` · 上架 ${a.age_days} 天` : ""}`;
}

function featCard(a) {
  const key = verdictKey(a);
  const v = VERDICTS?.[key];
  const href = a.type === "arb" || a.type === "new" || a.type === "fresh"
    ? storeUrl(a)
    : (a.url ?? "#");
  const attrs = a.region && a.region !== "web" && (a.type === "new" || a.type === "fresh" || a.type === "arb")
    ? `data-id="${esc(a.id)}" data-region="${esc(a.region || "us")}"`
    : `data-item="${esc(a.id)}"`;
  const dirTag = a.type === "arb"
    ? (directionOf(a) === "in" ? `<span class="tag fresh">搬进${homeLabel()}</span>`
      : directionOf(a) === "out" ? `<span class="tag new">搬出${homeLabel()}</span>` : "")
    : "";
  return `<div class="feat-card${v?.v === "build" ? " is-build" : ""}" ${attrs}>
    <div class="feat-top">${verdictChip(key)}${dirTag}<span class="feat-meta">${featMeta(a)}</span></div>
    <div class="feat-title c-app"><a href="${esc(href)}" target="_blank" rel="noopener" title="${esc(a.name)} — 站内查看详情">${esc(a.name)}</a>${a.type === "new" || a.type === "fresh" ? gameTag(a) : ""}${indieHtml(a)}</div>
    <p class="feat-why">${esc(v?.why ?? a.tagline ?? "")}</p>
  </div>`;
}

function renderFeatured() {
  const grid = $("#featuredGrid"), note = $("#featuredNote");
  if (!grid) return;
  if (!dayData) { grid.innerHTML = `<div class="loading-note">加载中…</div>`; return; }
  if (note) note.textContent = `${dates[idx] ?? ""} · 按结论强度排序`;
  const picks = featuredItems();
  if (!picks.length) {
    grid.innerHTML = `<div class="feat-empty">该日暂无带结论（★/△）的信号——结论需要连续多天在榜才会产生，看下方完整列表或切换日期。</div>`;
    return;
  }
  grid.innerHTML = picks.map(featCard).join("");
}

// 方法速览：4 张说明卡跟随平台联动（切平台时整组替换，避免「讲 App 的卡配着小游戏榜单」的错位）
const METHOD_META = {
  app: [
    { title: "🆕 新 App 冲榜", cls: "c-new", desc: "上架 30 天内挤进榜单——刚上线，又有人买单" },
    { title: "🔥 赚钱信号", cls: "c-fresh", desc: "三个月内站稳畅销/付费榜——上榜即用钱投票" },
    { title: "🌍 跨区搬运", cls: "c-arb", desc: "八区上架矩阵找空缺，进国候选附国区疑似同类" },
    { title: "🌐 Web 信号", cls: "", desc: "PH / Show HN · TrustMRR 验证收入 · IH 自报 · ☕ 打赏渠道扫描，切「Web 产品」查看" },
  ],
  web: [
    { title: "🌐 新发布 · 社区自荐", cls: "c-new", desc: "Product Hunt / Show HN / IH 新面孔——热度 ≠ 收入" },
    { title: "💰 验证收入", cls: "c-fresh", desc: "TrustMRR 支付渠道验证——最硬的赚钱证据" },
    { title: "🧑‍💻 自报收入", cls: "c-arb", desc: "Indie Hackers 自报 ≥ $100/mo——未验证，仅作线索" },
    { title: "🎮 小游戏榜", cls: "", desc: "微信畅销榜 + 抖音热词 + 抖音月榜，切「小游戏」查看" },
  ],
  mini: [
    { title: "🎮 微信畅销榜", cls: "c-fresh", desc: "应用宝官方榜，收入排名代理——出名次不出流水" },
    { title: "🆕 新进榜 · 新游榜", cls: "c-new", desc: "新进畅销榜与新游榜新面孔——增长动作进行中" },
    { title: "📈 收入跃升", cls: "c-arb", desc: "畅销榜单日跃升 ≥5 名——收入上升的代理信号" },
    { title: "🔍 抖音游戏热词", cls: "", desc: "官方热榜浮出的游戏词——玩家在搜什么，选题风向参考" },
  ],
};
function renderMethod() {
  const el = $("#method");
  if (!el) return;
  el.innerHTML = METHOD_META[platform].map((m) =>
    `<div class="ms-item"><b class="${m.cls}">${m.title}</b><span>${m.desc}</span></div>`).join("");
}

function renderHeroAndStats() {
  const date = dates[idx];
  const sel = $("#dateSel");
  if (sel) sel.value = date;
  const prev = $("#prevDay"), next = $("#nextDay");
  if (prev) prev.disabled = idx <= 0;
  if (next) next.disabled = idx >= dates.length - 1;
  renderMethod();
  renderStats();
  renderFeatured();
}

let daySeq = 0; // 快速切换日期时丢弃过期响应
async function selectDay(i) {
  const seq = ++daySeq;
  idx = i;
  const date = dates[idx];
  $("#dateSel").value = date;
  $("#list").innerHTML = `<div class="skeleton-row"></div><div class="skeleton-row"></div>`;
  dayData = null;
  let data;
  try {
    data = await loadDay(date);
  } catch (err) {
    if (seq !== daySeq) return;
    $("#list").innerHTML = `<div class="empty-block">加载失败：${esc(err.message)}</div>`;
    return;
  }
  if (seq !== daySeq) return;
  dayData = data;
  renderHeroAndStats();
  renderList();
}

function setPlatform(p, { silent = false } = {}) {
  if (platform === p) return;
  platform = p;
  if (!silent) localStorage.setItem("vw_platform", platform);
  // crufts：Web/小游戏平台没有地区/分类概念，切过来时清掉残留，避免看不见的筛选生效
  if (platform === "web" || platform === "mini") { region = "all"; cat = "all"; }
  document.body.classList.toggle("platform-web", platform === "web");
  document.body.classList.toggle("platform-app", platform === "app");
  document.body.classList.toggle("platform-mini", platform === "mini");
  // 校验 sig 在当前平台存在，否则退回「全部」
  if (!SIG_TABS[platform].some(([k]) => k === sig)) sig = "all";
  document.querySelectorAll(".seg-platform button").forEach((b) => b.classList.toggle("on", b.dataset.platform === platform));
  syncChips();
  renderTabs();
  renderList();
  renderHeroAndStats();
}

function syncChips() {
  document.querySelectorAll("#catChips button").forEach((b) => b.classList.toggle("on", b.dataset.cat === cat));
  document.querySelectorAll("#regionChips button").forEach((b) => b.classList.toggle("on", b.dataset.region === region));
}

async function init() {
  // 结论层快照(失败不阻塞页面,只是没有 chip)与日期清单并行拉取，缩短首屏等待
  const [verdicts, cfg] = await Promise.all([
    jf("data/insights.json", NO_STORE).then((d) => d.verdicts ?? {}).catch(() => null),
    jf("data/index.json", NO_STORE),
  ]);
  VERDICTS = verdicts;
  if (Array.isArray(cfg)) { dates = cfg; } else { dates = cfg.dates; regions = cfg.regions ?? []; SOURCES = cfg.sources ?? {}; }
  showHealthBanner(cfg.health, dates.at(-1));
  // 数据新鲜度：回访用户第一眼要知道"这是哪天的数据"
  const fn = $("#freshNote");
  if (fn) fn.textContent = `最新数据 ${dates.at(-1)} · 每天北京时间 04:00 更新 · 结论标签含义见右上「口径」`;
  for (const r of regions) REGION_MAP[r.cc] = r;
  // 我的市场选择器
  const homeSel = $("#homeSel");
  if (homeSel) {
    homeSel.innerHTML = regions.map((r) => `<option value="${r.cc}"${r.cc === home ? " selected" : ""}>${r.label}</option>`).join("");
    homeSel.value = home;
    homeSel.addEventListener("change", () => { home = homeSel.value; localStorage.setItem("vw_home", home); renderList(); renderHeroAndStats(); });
  }
  // 隐藏大厂开关（知名公司上榜对选品没有参考价值）
  const bt = $("#brandToggle");
  const syncBrandToggle = () => {
    if (bt) { bt.textContent = `隐藏大厂：${hideBrand ? "开" : "关"}`; bt.classList.toggle("off", !hideBrand); }
  };
  if (bt) {
    syncBrandToggle();
    bt.addEventListener("click", () => {
      hideBrand = !hideBrand;
      localStorage.setItem("vw_hidebrand", hideBrand ? "1" : "0");
      syncBrandToggle();
      renderList(); renderFeatured(); renderStats();
    });
  }
  // 区域筛选 chip 动态生成（与管道配置一致）
  $("#regionChips").innerHTML =
    `<button data-region="all" class="on">全部地区</button>` +
    regions.map((r) => `<button data-region="${r.cc}">${r.label}</button>`).join("");
  if (region !== "all") syncChips();

  const sel = $("#dateSel");
  const ymd = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  const tDay = ymd(new Date());
  const yDay = ymd(new Date(Date.now() - 86400000));
  const dateLabel = (d) => (d === tDay ? "今天 · " : d === yDay ? "昨天 · " : "") + d.slice(5);
  sel.innerHTML = dates.map((d) => `<option value="${d}">${dateLabel(d)}</option>`).join("");
  sel.value = dates.at(-1);
  sel.addEventListener("change", () => selectDay(dates.indexOf(sel.value)));
  $("#prevDay")?.addEventListener("click", () => idx > 0 && selectDay(idx - 1));
  $("#nextDay")?.addEventListener("click", () => idx < dates.length - 1 && selectDay(idx + 1));

  // 信号标签（全部/新动态/赚钱信号/搬运机会）
  $("#tabs")?.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    sig = b.dataset.sig;
    // 搬运机会视图：默认只看应用（游戏进国需版号，难度完全不同），用户可手动切回「游戏」
    if (sig === "arb" && cat === "all") {
      cat = "app";
      syncChips();
    }
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
    renderList();
  });
  // 平台切换（导航栏与列表头部两处，状态同步）
  document.querySelectorAll(".seg-platform").forEach((seg) => {
    seg.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      setPlatform(b.dataset.platform);
    });
  });
  // 订阅下拉（保留 RSS，邮件订阅后续再做）
  const subBtn = $("#subBtn"), subPanel = $("#subPanel");
  if (subBtn && subPanel) {
    const on = (v) => { subPanel.hidden = !v; subBtn.setAttribute("aria-expanded", String(v)); };
    document.addEventListener("click", (e) => {
      if (e.target.closest("#subBtn") || e.target.closest("#subPanel")) return;
      if (!subPanel.hidden) on(false);
    });
    subBtn.addEventListener("click", () => on(subPanel.hidden));
  }
  $("#regionChips")?.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    region = b.dataset.region;
    syncChips();
    renderList(); renderFeatured(); renderStats();
  });
  $("#catChips")?.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    cat = b.dataset.cat;
    syncChips();
    renderList(); renderFeatured(); renderStats();
  });
  $("#search")?.addEventListener("input", (e) => { query = e.target.value; renderList(); renderStats(); renderFeatured(); });

  // 点行名 → 站内详情弹窗：App 走 iTunes 实时详情，Web / 小游戏走站内快照详情。
  // 只拦「行名」链接（.c-app / .panel-row 的直接子 <a>）：行内其它外链（国区疑似同类、已上架区域等）保持默认行为。
  const activateRow = (e) => {
    const a = e.target.closest("a");
    if (!a) return;
    const host = a.parentElement;
    if (!host || !(host.classList.contains("c-app") || host.classList.contains("panel-row"))) return;
    const row = a.closest("[data-item], [data-id]");
    if (!row) return;
    const itemId = row.dataset.item;
    if (itemId) {
      const it = dayData?.items?.find((x) => x.id === itemId);
      if (it) { e.preventDefault(); if (it.type === "wxgame") openMiniDetail(it); else openWebDetail(it); return; }
    }
    if (row.dataset.id) { e.preventDefault(); openDetail(row.dataset.id, row.dataset.region || "us"); }
  };
  $("#list")?.addEventListener("click", activateRow);
  // 今日精选卡片复用列表的详情弹窗逻辑（卡片带同样的 data-id/data-item 属性）
  $("#featured")?.addEventListener("click", activateRow);

  const modal = $("#modal");
  // 「口径与边界」：导航按钮 → 弹窗（复用详情弹窗的焦点圈定 / Esc / 遮罩关闭）
  $("#aboutBtn")?.addEventListener("click", () => {
    const tpl = $("#aboutTpl");
    $("#modalBody").innerHTML = tpl ? tpl.innerHTML : "";
    modal.hidden = false;
    document.body.classList.add("modal-open");
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    $("#modalClose")?.focus({ preventScroll: true });
  });
  const close = () => {
    modal.hidden = true;
    document.body.classList.remove("modal-open");
    $("#modalBody").innerHTML = `<div class="loading-note">加载详情…</div>`;
    const back = lastFocused;
    lastFocused = null;
    if (back && back.isConnected) back.focus({ preventScroll: true });
  };
  $("#modalClose")?.addEventListener("click", close);
  $("#modalBackdrop")?.addEventListener("click", close);
  document.addEventListener("keydown", (e) => {
    if (modal.hidden) return;
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key === "Tab") {
      const focusables = modal.querySelectorAll('a[href], button:not([disabled]), select, input, [tabindex]:not([tabindex="-1"])');
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === modal)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  // 初始平台态（body class、seg 高亮、tabs）与选择器同步
  document.body.classList.add(platform === "web" ? "platform-web" : platform === "mini" ? "platform-mini" : "platform-app");
  document.querySelectorAll(".seg-platform button").forEach((b) => b.classList.toggle("on", b.dataset.platform === platform));
  if (!SIG_TABS[platform].some(([k]) => k === sig)) sig = "all"; // URL 预设了当前平台不存在的信号时退回「全部」
  renderTabs();

  await selectDay(dates.length - 1);
}

init().catch((err) => { $("#list").innerHTML = `<div class="empty-block">初始化失败：${esc(err.message)}（本地预览请用 http 服务打开）</div>`; });

// ===== 站内详情弹窗：数据实时取自 iTunes 官方接口（支持浏览器跨域），绕开 App Store 的区域跳转 =====
const fmtNum = (n) => (n == null ? "-" : Number(n).toLocaleString("en-US"));

function detailShell(m, region) {
  const icon = (m.artworkUrl512 || m.artworkUrl100 || "").replace(/\/\d+x\d+/, "/512x512");
  const shots = (m.screenshotUrls || []).slice(0, 6)
    .map((u) => `<img src="${esc(u)}" alt="${esc(m.trackName ?? "")} 截图" loading="lazy">`).join("");
  const label = REGION_MAP[region]?.label ?? region.toUpperCase();
  return `
  <div class="d-head">
    <img src="${esc(icon)}" alt="${esc(m.trackName ?? "")} 图标">
    <div class="d-title">
      <h3>${esc(m.trackName ?? "-")}</h3>
      <div class="d-dev">${esc(m.sellerName ?? m.artistName ?? "-")}</div>
      <div class="d-meta">
        <span>分类 <b>${esc((m.genres ?? []).join(" / ") || "-")}</b></span>
        <span>价格 <b>${esc(m.formattedPrice ?? "-")}</b></span>
        <span>评分 <b>${m.averageUserRating != null ? Number(m.averageUserRating).toFixed(2) : "-"} (${fmtNum(m.userRatingCount)})</b></span>
      </div>
    </div>
  </div>
  <div class="d-section">
    <h4>各区域上架情况</h4>
    <div class="d-regions" id="dRegions">
      <a class="d-region ok" href="https://apps.apple.com/${esc(region)}/app/id${esc(String(m.trackId))}" target="_blank" rel="noopener">${esc(label)}（当前）</a>
    </div>
  </div>
  ${shots ? `<div class="d-section"><h4>预览截图</h4><div class="d-shots">${shots}</div></div>` : ""}
  <div class="d-section"><h4>介绍</h4><div class="d-desc">${esc(m.description ?? "无")}</div></div>
  <div class="d-note">详情实时读取自 Apple iTunes 官方接口。区域按钮指向对应商店网页；若与你 Apple ID 区域不同，手机上可能提示不可用，建议在浏览器中查看网页版。</div>`;
}

// ===== 站内详情弹窗：Web / 小游戏（只用站内每日快照渲染，不跳第三方） =====
function openModalShell() {
  $("#modal").hidden = false;
  document.body.classList.add("modal-open");
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  $("#modalClose")?.focus({ preventScroll: true });
}

function detailHead({ icon, name, sub, tags = [] }) {
  const thumb = icon
    ? `<img src="${esc(icon)}" alt="${esc(name)} 图标" referrerpolicy="no-referrer"
         onerror="this.outerHTML='<div class=\\'d-icon-ph\\'>${esc((name ?? "?").slice(0, 1))}</div>'">`
    : `<div class="d-icon-ph">${esc((name ?? "?").slice(0, 1))}</div>`;
  return `<div class="d-head">
    ${thumb}
    <div class="d-title">
      <h3>${esc(name ?? "-")}</h3>
      <div class="d-dev">${esc(sub ?? "-")}</div>
      ${tags.length ? `<div class="d-meta">${tags.join("")}</div>` : ""}
    </div>
  </div>`;
}

const kvRow = (label, value) => `<div class="d-kv-row"><span>${esc(label)}</span><b>${value}</b></div>`;

// 结论层理由（insights.json）：把"为什么值得看"带进详情，而不是只给一行数据
function verdictSection(key) {
  const v = VERDICTS?.[key];
  if (!v || v.v === "skip") return "";
  return `<div class="d-section"><h4>结论 · ${v.v === "build" ? "★ " + VERDICT_LABEL.build : "△ " + VERDICT_LABEL.watch}</h4>
    <div class="d-desc">${esc(v.why ?? "")}</div></div>`;
}

const WX_LIST_META = {
  bestsell: { label: "微信小游戏畅销榜", caliber: "应用宝官方榜单快照。畅销榜只出名次、无流水金额，属「排名 = 收入代理」的估算档信号。" },
  newgame: { label: "微信小游戏新游榜", caliber: "应用宝官方新游榜快照，反映近期上架并在榜的新面孔。" },
  douyin: { label: "抖音小游戏月榜", caliber: "抖音无官方公开收入榜；ADX（DataEye）月度 Top100 经 GameLook 发布，此处摘要引用 Top10。" },
  hotword: { label: "抖音热词", caliber: "抖音官方热榜中浮出的游戏/小游戏相关词，热值为官方口径——选题风向参考。" },
};

// 近 N 天在榜轨迹：日流给不出的「持续性」证据（跨日快照在站内）
async function loadWxTrack(item, holder) {
  const days = dates.filter((d) => d <= dates[idx] && (!SOURCES.wxyx || d >= SOURCES.wxyx)).slice(-7);
  const rows = await Promise.all(days.map(async (d) => {
    const j = await jf(`data/${d}/wxyx.json`).catch(() => null);
    const arr = item.list === "newgame" ? j?.new_games : j?.bestsell;
    const g = (arr ?? []).find((x) => x.pkg_name === item.pkg);
    return g ? { d, rank: g.rank, delta: g.rank_delta ?? null, isNew: !!g.is_new } : null;
  }));
  if (!holder.isConnected) return; // 用户已关闭弹窗
  const list = rows.filter(Boolean);
  if (!list.length) {
    holder.innerHTML = `<div class="d-note">暂无历史快照（该榜从 09-07 起开始采集）。</div>`;
    return;
  }
  const best = Math.min(...list.map((r) => r.rank));
  holder.innerHTML = `<div class="d-note">近 ${days.length} 天窗口内在榜 ${list.length} 天，最好名次 #${best}。</div>
    <div class="d-track">${list.map((r) => `<span class="d-track-item"><b>${esc(r.d.slice(5))}</b> #${r.rank}${
      r.isNew ? " 🆕" : r.delta != null && r.delta > 0 ? ` ↑${r.delta}` : r.delta != null && r.delta < 0 ? ` ↓${-r.delta}` : ""
    }</span>`).join("")}</div>`;
}

function openMiniDetail(a) {
  openModalShell();
  const meta = WX_LIST_META[a.list] ?? { label: a.srcLabel ?? "小游戏榜", caliber: "" };
  const tags = [];
  if (a.rank != null) tags.push(`<span>${esc(meta.label)} <b>#${a.rank}</b></span>`);
  if (a.hotValue != null) tags.push(`<span>热值 <b>${fmtNum(a.hotValue)}</b></span>`);
  if (a.rank_delta != null) tags.push(`<span>较上次 <b>${a.rank_delta > 0 ? `↑${a.rank_delta}` : a.rank_delta < 0 ? `↓${-a.rank_delta}` : "持平"}</b></span>`);
  else if (a.is_new) tags.push(`<span><b>🆕 新进榜</b></span>`);

  let html = detailHead({ icon: a.icon, name: a.name, sub: a.developer ?? "未知开发商", tags });
  html += verdictSection(`web:wxyx:${a.id.slice(3)}`);

  // 抖音月榜：把整份 Top10 摊在站内（原文只作溯源链接）
  if (a.list === "douyin") {
    const dy = dayData?.douyin;
    if (dy?.top10?.length) {
      html += `<div class="d-section"><h4>${esc(dy.month)} 月榜 Top10（ADX 口径）</h4>
        <ol class="d-list">${dy.top10.map((n) => `<li>${esc(n)}</li>`).join("")}</ol></div>`;
    }
  }
  if (a.list === "bestsell" || a.list === "newgame") {
    html += `<div class="d-section"><h4>近 7 天在榜轨迹</h4><div id="dTrack"><div class="d-loading">查询历史快照…</div></div></div>`;
  }
  html += `<div class="d-section"><h4>口径说明</h4><div class="d-note">${esc(meta.caliber)}</div>
    <div class="d-src">${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">榜单原始页面 ↗</a>` : ""}</div></div>`;
  $("#modalBody").innerHTML = html;

  if (a.list === "bestsell" || a.list === "newgame") {
    const holder = $("#dTrack");
    if (holder) loadWxTrack(a, holder).catch(() => { holder.innerHTML = `<div class="d-note">历史快照读取失败。</div>`; });
  }
}

const WEB_SRC_META = {
  trustmrr: { label: "TrustMRR", caliber: "收入经 Stripe / RevenueCat 等支付渠道验证（revenue_verified=true），数据源每小时更新；按来源 AUP 仅作摘要引用并链回原站。" },
  indiehackers: { label: "Indie Hackers", caliber: "收入为开发者自报（revenue_verified=false），水分大、仅作线索，勿与验证档混淆。" },
  producthunt: { label: "Product Hunt", caliber: "社区自荐 launch，说明有产品动态，不代表有收入。" },
  show_hn: { label: "Hacker News · Show HN", caliber: "社区发布与讨论热度（分数/评论），热度 ≠ 收入。" },
};

function openWebDetail(a) {
  openModalShell();
  const tags = [];
  let rows = "";
  let extra = "";

  if (a.type === "webrev") {
    tags.push(`<span>近 30 天收入 <b>$${fmtNum(Math.round(a.revenue_last30d ?? 0))}</b></span>`);
    if (a.revenue_delta != null) tags.push(`<span>变动 <b>${a.revenue_delta >= 0 ? "+" : ""}${Math.round(a.revenue_delta * 100)}%</b></span>`);
    if (a.on_sale) tags.push(`<span><b>出售中</b></span>`);
    rows = kvRow("分类", esc(a.category ?? "-"))
      + (a.prev_revenue_last30d != null ? kvRow("变动前", `$${fmtNum(Math.round(a.prev_revenue_last30d))}`) : "")
      + kvRow("可信度", "✔ 支付渠道验证");
  } else if (a.type === "showhn") {
    tags.push(`<span>热度 <b>${fmtNum(a.points)} 分 · ${fmtNum(a.comments)} 评</b></span>`);
    rows = kvRow("发布", `${a.age_days ?? "-"} 天前`) + kvRow("可信度", "社区热度（非收入）");
    if (a.hn_url) extra = `<div class="d-src"><a href="${esc(a.hn_url)}" target="_blank" rel="noopener">HN 讨论帖 ↗</a>${a.url && a.url !== a.hn_url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">产品页 ↗</a>` : ""}</div>`;
  } else {
    const isIH = a.source === "indiehackers";
    if (isIH) tags.push(`<span>自报月收入 <b>${a.revenue_monthly != null ? "$" + fmtNum(Math.round(a.revenue_monthly)) + "/mo" : "未知"}</b></span>`);
    if (a.published) tags.push(`<span>发布 <b>${esc(a.published.slice(0, 10))}</b></span>`);
    rows = kvRow("来源", esc(a.sourceLabel ?? "-")) + kvRow("可信度", isIH ? "开发者自报（未验证）" : "社区自荐（非收入）");
  }

  const srcMeta = WEB_SRC_META[a.source] ?? { label: a.sourceLabel ?? "Web 产品", caliber: "" };
  let html = detailHead({ icon: null, name: a.name, sub: srcMeta.label, tags });
  html += verdictSection(a.type === "webrev" ? `web:trustmrr:${a.id.slice(3)}` : a.type === "showhn" ? `web:show_hn:${a.id.slice(3)}` : `web:${a.source}:${a.id.slice(3)}`);
  if (a.tagline) html += `<div class="d-section"><h4>一句话简介</h4><div class="d-desc">${esc(a.tagline)}</div></div>`;
  html += `<div class="d-section"><h4>关键信息</h4><div class="d-kv">${rows}</div>${extra}</div>`;
  html += `<div class="d-section"><h4>口径说明</h4><div class="d-note">${esc(srcMeta.caliber)}</div>
    <div class="d-src">${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">原始页面 ↗</a>` : ""}</div></div>`;
  html += `<div class="d-note">详情由站内每日快照渲染；外链仅供溯源，不影响站内阅读。</div>`;
  $("#modalBody").innerHTML = html;
}

async function openDetail(id, region) {
  const body = $("#modalBody");
  openModalShell();
  body.innerHTML = `<div class="d-loading">正在从 App Store 读取详情…</div>`;
  let m;
  try {
    m = (await jf(`https://itunes.apple.com/lookup?id=${id}&country=${region}`)).results?.[0];
  } catch { m = null; }
  if (!m) { body.innerHTML = `<div class="d-loading">未找到该 App（可能已下架或该区域无数据）。</div>`; return; }
  body.innerHTML = detailShell(m, region);

  // 其余区域可用性并行查询，逐个补进列表
  const holder = $("#dRegions");
  const others = regions.filter((r) => r.cc !== region);
  for (const r of others) {
    const span = document.createElement("span");
    span.className = "d-region no";
    span.textContent = `${r.label} 查询中`;
    holder.appendChild(span);
    jf(`https://itunes.apple.com/lookup?id=${id}&country=${r.cc}`)
      .then((j) => {
        const ok = (j.results?.length ?? 0) > 0;
        if (ok) {
          span.className = "d-region ok";
          span.innerHTML = `<a href="https://apps.apple.com/${esc(r.cc)}/app/${esc(String(id))}" target="_blank" rel="noopener">${esc(r.label)}</a>`;
        } else {
          span.textContent = `${r.label} 未上架`;
        }
      })
      .catch(() => { span.textContent = `${r.label} 查询失败`; });
  }
}