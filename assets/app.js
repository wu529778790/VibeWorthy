// VibeWorthy 官网数据逻辑：平台（iOS App / Web 产品）× 信号（新动态 / 赚钱信号 / 搬运机会）两级导航
// + 分类/地区筛选 + 搜索 + 站内详情弹窗
const $ = (s) => document.querySelector(s);
const setText = (s, v) => { const el = document.querySelector(s); if (el) el.textContent = v; };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const storeUrl = (a) => a.url || `https://apps.apple.com/${a.region || "us"}/app/id${a.id}`;
const jf = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`); return r.json(); });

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

let dates = [];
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
  if (p.get("platform") === "app" || p.get("platform") === "web") platform = p.get("platform");
  else {
    const saved = localStorage.getItem("vw_platform"); // URL 未指定时恢复上次选择
    if (saved === "app" || saved === "web") platform = saved;
  }
  sig = p.get("sig") || "all";
}

function ageOf(a) { return a.age_days ?? 9999; }

async function loadDay(date) {
  const [ne, arb, hn, tm, ih, ph] = await Promise.all([
    jf(`data/${date}/new-entrants.json`),
    jf(`data/${date}/arbitrage.json`).catch(() => ({ candidates: [] })),
    jf(`data/${date}/show-hn.json`).catch(() => null), // 09-03 起才有该文件
    jf(`data/${date}/trustmrr.json`).catch(() => null),
    jf(`data/${date}/indiehackers.json`).catch(() => null), // 09-04 起才有该文件
    jf(`data/${date}/producthunt.json`).catch(() => null),
  ]);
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
  return { items, hasYoungScan, entrantCount: entrants.length, hasWeb: !!(hn || tm || ih || ph) };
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
  if (a.type === "showhn") {
    return `<div class="row" data-region="web">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener" title="${esc(a.name)}">${esc(a.name)}</a>${verdictChip(`web:show_hn:${a.id.slice(3)}`)}<span class="tag hn">Show HN</span></div>
      <div class="c-cat">Web</div>
      <div class="c-dev" title="${esc(a.developer ?? "—")}">${esc(a.developer ?? "-")}</div>
      <div class="c-rank">${a.points ?? 0} 分 · ${a.comments ?? 0} 评</div>
      <div class="c-age">${ageHtml(a)}</div>
    </div>`;
  }
  if (a.type === "webrev") {
    const rev = a.revenue_last30d != null ? `$${Math.round(a.revenue_last30d).toLocaleString("en-US")}` : "-";
    const move = a.revenue_delta != null
      ? `<span class="tag ${a.revenue_delta >= 0 ? "fresh" : "nothing"}">${a.revenue_delta >= 0 ? "+" : ""}${Math.round(a.revenue_delta * 100)}%</span>`
      : "";
    return `<div class="row" data-region="web">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener" title="${esc(a.name)}">${esc(a.name)}</a>${verdictChip(`web:trustmrr:${a.id.slice(3)}`)}${move}<span class="tag verified">✔ 验证收入</span>${a.on_sale ? `<span class="tag sale">出售中</span>` : ""}</div>
      <div class="c-cat" title="${esc(a.category ?? "Web 产品")}">${esc(a.category ?? "Web 产品")}</div>
      <div class="c-dev" title="收入经支付渠道验证（数据源 TrustMRR）">TrustMRR</div>
      <div class="c-rank">近30天 ${rev}</div>
      <div class="c-age"></div>
    </div>`;
  }
  if (a.type === "webopen") {
    const rev = a.revenue_monthly != null ? `自报 $${Math.round(a.revenue_monthly).toLocaleString("en-US")}/mo` : (a.source === "indiehackers" ? "自报收入未知" : "");
    const pub = a.published ? a.published.slice(0, 10) : "";
    return `<div class="row" data-region="web">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener" title="${esc(a.name)}">${esc(a.name)}</a>${verdictChip(`web:${a.source}:${a.id.slice(3)}`)}<span class="tag ${a.source === "producthunt" ? "hn" : "self"}">${esc(a.sourceLabel)}</span></div>
      <div class="c-cat">Web</div>
      <div class="c-dev" title="${pub || "-"}">${pub || "-"}</div>
      <div class="c-rank">${esc(a.tagline ?? "")}${rev ? ` <span class="tag game">${esc(rev)}</span>` : ""}</div>
      <div class="c-age"></div>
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
  </div>`;
}

const gameTag = (a) => (a.is_game === true ? `<span class="tag game">游戏</span>` : "");
const brandTag = (a) => (a.tier === "brand" ? `<span class="tag game">知名公司</span>` : "");

// ===== 平台 × 信号 → 渲染分组（每组：标题 / 说明 / 匹配 / 排序 / 空态文案） =====
const SIG_TABS = {
  app: [["all", "全部"], ["new", "新动态"], ["money", "赚钱信号"], ["arb", "搬运机会"]],
  web: [["all", "全部"], ["new", "新动态"], ["money", "赚钱信号"]],
};
function groupsOf() {
  if (platform === "web") return sig === "money" ? ["webrev", "webself"] : sig === "new" ? ["webnews"] : ["webnews", "webrev", "webself"];
  return sig === "all" ? ["new", "fresh", "arb"] : sig === "new" ? ["new"] : sig === "money" ? ["fresh"] : ["arb"];
}

const MATCH = {
  new: (a) => a.type === "new",
  fresh: (a) => a.type === "fresh",
  arb: (a) => a.type === "arb",
  webnews: (a) => a.type === "showhn" || (a.type === "webopen" && !a.money),
  webrev: (a) => a.type === "webrev",
  webself: (a) => a.type === "webopen" && a.money === true,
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
};
const GROUP_META = {
  new: { title: "新 App 冲榜", cls: "n-new", desc: "今日在榜且上架 ≤30 天", empty: "今日无" },
  fresh: { title: "被验证的赚钱信号", cls: "n-fresh", desc: "在榜且上架 31-90 天，上榜即用户用钱投票", empty: "今日无" },
  arb: { title: "搬运机会", cls: "n-arb", desc: "按当日可执行度排序，动手前需人工复核", empty: "今日无命中" },
  webnews: { title: "新发布 · 社区自荐", cls: "n-new", desc: "Product Hunt / Show HN / Indie Hackers 新面孔（热度 ≠ 收入）", empty: "当日未抓取或无新发布" },
  webrev: { title: "验证收入 · TrustMRR", cls: "n-fresh", desc: "收入经支付渠道验证（摘要引用原站），按近30天收入排", empty: "当日未抓取或无" },
  webself: { title: "自报收入 · 新面孔", cls: "n-new", desc: "Indie Hackers 自报（未验证）≥ $100/mo，按自报收入排", empty: "当日无 ≥$100/mo 的自报新面孔" },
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
    html += rows.length ? rows.map(rowHtml).join("") : `<div class="empty-block">${meta.empty}</div>`;
  }
  el.innerHTML = html;
}

function renderStats() {
  if (!dayData) return;
  const hl = homeLabel();
  if (platform === "web") {
    const rev = filtered("webrev");
    setText("#statNew", filtered("webnews").length); setText("#statNewLabel", "新发布");
    setText("#statFresh", rev.length); setText("#statFreshLabel", "验证收入");
    setText("#statIn", filtered("webself").length); setText("#statInLabel", "自报收入");
    setText("#statOut", rev.filter((a) => a.on_sale).length); setText("#statOutLabel", "出售中");
  } else {
    // 与列表同口径：统计永远等于「当前筛选下列表实际展示的行数」，含隐藏大厂/地区/分类
    const arb = filtered("arb");
    setText("#statNew", filtered("new").length); setText("#statNewLabel", "新 App 冲榜");
    setText("#statFresh", filtered("fresh").length); setText("#statFreshLabel", "赚钱信号");
    setText("#statIn", arb.filter((a) => directionOf(a) === "in").length); setText("#statInLabel", `搬进${hl}`);
    setText("#statOut", arb.filter((a) => directionOf(a) === "out").length); setText("#statOutLabel", `搬出${hl}`);
  }
}

function renderHero() {
  const tit = $("#heroTitle"), sub = $("#heroSub");
  if (tit) tit.innerHTML = platform === "app"
    ? `谁的新 App，<br>正在被<span class="accent">真金白银</span>验证`
    : `谁的 Web 产品，<br>正在被<span class="accent">真金白银</span>验证`;
  if (sub) sub.textContent = platform === "app"
    ? "每天自动追踪 8 个热门区域的 App Store 榜单，挖出新 App 冲榜、早期赚钱证据与跨区搬运机会。"
    : "每天追踪 Product Hunt / Show HN 新发布与 TrustMRR 验证收入，找出海可对标的 Web 生意。";

  const panel = $("#heroPanel");
  if (!panel) return;
  let rows;
  if (platform === "web") {
    const ys = [...filtered("webrev"), ...filtered("webself")].sort(SORTS.webrev).slice(0, 3);
    rows = ys.map((a) => {
      const rev = a.type === "webrev"
        ? `$${Math.round(a.revenue_last30d || 0).toLocaleString("en-US")}/30天`
        : `自报 $${Math.round(a.revenue_monthly || 0).toLocaleString("en-US")}/mo`;
      const kind = a.type === "webrev" ? "✔ 验证" : "自报";
      return `<div class="panel-row"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="rk">${rev}</span><span class="age">${kind}</span></div>`;
    });
  } else {
    rows = filtered("fresh").slice(0, 3).map((a) =>
      `<div class="panel-row"><a href="${esc(storeUrl(a))}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="rk">${esc(rankText(a))}</span><span class="age fresh">🔥 ${a.age_days}天</span></div>`);
    if (!rows.length) rows = filtered("new").slice(0, 3).map((a) =>
      `<div class="panel-row"><a href="${esc(storeUrl(a))}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="rk">${esc(rankText(a))}</span><span class="age">${a.age_days}天</span></div>`);
  }
  panel.querySelector(".panel-body").innerHTML = rows.length ? rows.join("") : `<div class="panel-empty">今日暂无${platform === "web" ? " Web 收入信号" : "赚钱信号"}</div>`;
  panel.querySelector(".panel-title").textContent = `今日焦点 · ${platform === "web" ? "收入信号" : "赚钱信号"} · ${dates[idx]}`;
}

function renderHeroAndStats() {
  const date = dates[idx];
  const sel = $("#dateSel");
  if (sel) sel.value = date;
  const prev = $("#prevDay"), next = $("#nextDay");
  if (prev) prev.disabled = idx <= 0;
  if (next) next.disabled = idx >= dates.length - 1;
  renderStats();
  renderHero();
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
  // crufts：Web 平台没有地区/分类概念，切过来时清掉残留，避免看不见的筛选生效
  if (platform === "web") { region = "all"; cat = "all"; }
  document.body.classList.toggle("platform-web", platform === "web");
  document.body.classList.toggle("platform-app", platform === "app");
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
  // 结论层快照(失败不阻塞页面,只是没有 chip)
  VERDICTS = await jf("data/insights.json").then((d) => d.verdicts ?? {}).catch(() => null);
  const cfg = await jf("data/index.json");
  if (Array.isArray(cfg)) { dates = cfg; } else { dates = cfg.dates; regions = cfg.regions ?? []; }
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
      renderList(); renderHero(); renderStats();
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
    renderList(); renderHero(); renderStats();
  });
  $("#catChips")?.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    cat = b.dataset.cat;
    syncChips();
    renderList(); renderHero(); renderStats();
  });
  $("#search")?.addEventListener("input", (e) => { query = e.target.value; renderList(); renderStats(); renderHero(); });

  // 行内点击 App 名 → 站内详情弹窗（绕开 App Store 的区域劫持）
  $("#list")?.addEventListener("click", (e) => {
    const a = e.target.closest(".c-app a");
    if (!a || !a.href.includes("apps.apple.com")) return;
    const row = a.closest(".row");
    const id = row?.dataset.id, r = row?.dataset.region;
    if (!id) return;
    e.preventDefault();
    openDetail(id, r || "us");
  });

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
  document.body.classList.add(platform === "web" ? "platform-web" : "platform-app");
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

async function openDetail(id, region) {
  const body = $("#modalBody");
  $("#modal").hidden = false;
  document.body.classList.add("modal-open");
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const closer = $("#modalClose");
  if (closer) closer.focus({ preventScroll: true });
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