// VibeWorthy 官网数据逻辑：日期切换 + 分类切换 + 地区筛选 + 搜索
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

let dates = [];
let regions = []; // [{cc, label}]，来自 data/index.json
let idx = -1;
let dayData = null; // { items, hasYoungScan, entrantCount }
let tab = "all";
let home = localStorage.getItem("vw_home") || "cn"; // 我的市场，两个机会视图以此为准
let hideBrand = localStorage.getItem("vw_hidebrand") !== "0"; // 隐藏知名公司产品（默认开）
let region = "all";
let cat = "all"; // all | app | game
let query = "";
const REGION_MAP = {};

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
    const avail = Object.fromEntries(Object.entries(r.regions ?? {}).map(([cc, v]) => [cc, v.available === true]));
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
      score: r.score ?? 0,
    });
  }
  // Web 源：Show HN（管道 A 的 Web 半边）与 TrustMRR（管道 B 的 Web 半边）
  // region 固定 "web"：只在「全部地区」下出现，不参与区域筛选（诚实口径：它们无区域属性）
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
  for (const s of ih?.signals?.new_faces ?? []) {
    items.push({
      type: "webopen", id: `ih-${s.slug}`, name: s.name, source: "indiehackers",
      sourceLabel: "Indie Hackers", url: s.url, tagline: s.tagline,
      revenue_monthly: s.revenue_monthly, verified: false,
    });
  }
  for (const p of ph?.items ?? []) {
    items.push({
      type: "webopen", id: `ph-${p.id}`, name: p.name, source: "producthunt",
      sourceLabel: "Product Hunt", url: p.url, tagline: p.tagline, published: p.published,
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
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="tag hn">Show HN</span></div>
      <div class="c-cat">Web</div>
      <div class="c-dev">${esc(a.developer ?? "-")}</div>
      <div class="c-rank">${a.points ?? 0} 分 · ${a.comments ?? 0} 评</div>
      <div class="c-age">${ageHtml(a)}</div>
    </div>`;
  }
  if (a.type === "webrev") {
    const rev = a.revenue_last30d != null ? `$${Math.round(a.revenue_last30d).toLocaleString("en-US")}` : "-";
    const move = a.revenue_delta != null
      ? `<span class="tag ${a.revenue_delta >= 0 ? "fresh" : "game"}">${a.revenue_delta >= 0 ? "+" : ""}${Math.round(a.revenue_delta * 100)}%</span>`
      : "";
    return `<div class="row" data-region="web">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a>${move}<span class="tag verified">✔ 验证收入</span>${a.on_sale ? `<span class="tag game">出售中</span>` : ""}</div>
      <div class="c-cat">${esc(a.category ?? "Web 产品")}</div>
      <div class="c-dev">TrustMRR</div>
      <div class="c-rank">近30天 ${rev}</div>
      <div class="c-age"></div>
    </div>`;
  }
  if (a.type === "webopen") {
    const rev = a.revenue_monthly != null ? `自报 $${Math.round(a.revenue_monthly).toLocaleString("en-US")}/mo` : (a.source === "indiehackers" ? "自报收入未知" : "");
    return `<div class="row" data-region="web">
      <div class="c-app"><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="tag ${a.source === "producthunt" ? "hn" : "self"}">${esc(a.sourceLabel)}</span></div>
      <div class="c-cat">Web</div>
      <div class="c-dev">${esc(a.sourceLabel)}</div>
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
    return `<div class="row" data-id="${esc(a.id)}" data-region="${esc(a.region || "us")}">
      <div class="c-app"><a href="https://apps.apple.com/${esc(a.region || "us")}/app/id${esc(a.id)}" target="_blank" rel="noopener">${esc(a.name)}</a> ${gameTag(a)} ${brandTag(a)} ${indieHtml(a)}<span class="score-chip" title="可执行度：应用>游戏，indie/年轻/榜位强加分，单一市场空缺加分">可执行 ${score}</span></div>
      <div class="c-cat">${esc(a.category ?? "-")}</div>
      <div class="c-dev">${esc(a.developer ?? "-")}</div>
      <div class="c-rank">${esc(a.evidence)}</div>
      <div class="c-age"></div>
      <div class="c-hint ${dir === "out" ? "cn" : ""}">${esc(hintOf(a, dir))}${regionLinks ? `<span class="region-links">已上架：${regionLinks}</span>` : ""}</div>
    </div>`;
  }
  return `<div class="row" data-id="${esc(a.id)}" data-region="${esc(a.region || "us")}">
    <div class="c-app"><a href="${esc(storeUrl(a))}" target="_blank" rel="noopener">${esc(a.name)}</a> ${gameTag(a)} ${brandTag(a)} ${indieHtml(a)}</div>
    <div class="c-cat">${esc(a.category ?? "-")}</div>
    <div class="c-dev">${esc(a.developer ?? "-")}</div>
    <div class="c-rank">${esc(rankText(a))}</div>
    <div class="c-age">${ageHtml(a)}</div>
  </div>`;
}

const gameTag = (a) => (a.is_game === true ? `<span class="tag game">游戏</span>` : "");
const brandTag = (a) => (a.tier === "brand" ? `<span class="tag game">知名公司</span>` : "");

function filtered(type) {
  if (!dayData) return [];
  const q = query.trim().toLowerCase();
  const matchType = (a) => {
    if (type === "in" || type === "out") return a.type === "arb" && directionOf(a) === type;
    return a.type === type;
  };
  return dayData.items
    .filter(matchType)
    .filter((a) => !(hideBrand && a.tier === "brand")) // 知名公司上榜没有参考价值，默认隐藏
    .filter((a) => region === "all" || a.region === region)
    .filter((a) => cat === "all" || (cat === "game" ? a.is_game === true : a.is_game === false))
    .filter((a) => !q || [a.name, a.developer, a.category].some((f) => (f || "").toLowerCase().includes(q)))
    .sort((x, y) => {
      if (type === "in" || type === "out") return scoreOf(y, type) - scoreOf(x, type); // 机会按可执行度排
      if (type === "showhn") return (y.points ?? 0) - (x.points ?? 0); // 热度排
      if (type === "webrev") return (y.revenue_last30d ?? -1) - (x.revenue_last30d ?? -1); // 收入排
      if (type === "webopen") return (y.revenue_monthly ?? -1) - (x.revenue_monthly ?? -1); // 自报收入排，PH（无收入数）沉底
      return ageOf(x) - ageOf(y);
    });
}

function typeMeta(t) {
  const hl = homeLabel();
  if (t === "new") return { title: "今日动态 · 新 App 冲榜", cls: "n-new", desc: "在榜且上架 ≤30 天", empty: "今日无" };
  if (t === "fresh") return { title: "被验证的信号", cls: "n-fresh", desc: "在榜且上架 31-90 天，三个月内被用户用钱投票", empty: "今日无" };
  if (t === "showhn") return { title: "Show HN · 新发布", cls: "n-new", desc: "最近 24h Hacker News 新产品，按热度排（社区自荐，热度 ≠ 收入）", empty: "当日未抓取或无" };
  if (t === "webopen") return { title: "Web 动态 · 自报与社区", cls: "n-new", desc: "Indie Hackers 自报收入新面孔 + Product Hunt 新发布（非验证信号，按自报收入排）", empty: "当日未抓取或无" };
  if (t === "webrev") return { title: "Web 收入 · TrustMRR", cls: "n-fresh", desc: "收入经支付渠道验证，摘要引用自 TrustMRR，按近30天收入排", empty: "当日未抓取或无" };
  if (t === "in") return { title: `搬进${hl}`, cls: "n-arb", desc: `其他区在榜、${hl}区空缺，按可执行度排序，动手前需人工复核`, empty: "今日无命中" };
  return { title: `搬出${hl}`, cls: "n-new", desc: `${hl}区在榜、海外空缺，按可执行度排序，动手前需人工复核`, empty: "今日无命中" };
}

function renderList() {
  const el = $("#list");
  if (!dayData) { el.innerHTML = `<div class="loading-note">加载中…</div>`; return; }
  const groups = tab === "all" ? ["new", "fresh", "showhn", "webrev", "webopen", "in", "out"] : [tab];
  let html = "";
  if (!dayData.hasYoungScan) {
    html += `<div class="day-note">该日为旧版管道数据，年轻 App 扫描未运行（09-03 起上线），仅显示搬运机会。</div>`;
  } else if (!dayData.hasWeb) {
    html += `<div class="day-note">该日未抓取 Show HN / TrustMRR（09-03 起上线），仅显示 App Store 数据。</div>`;
  }
  for (const t of groups) {
    const rows = filtered(t);
    const meta = typeMeta(t);
    html += `<div class="list-head"><b class="${meta.cls}">${esc(meta.title)}</b><span>${esc(meta.desc)} · ${rows.length}</span></div>`;
    if (t === "in" && cat === "app") {
      html += `<div class="day-note">已默认只看应用${home === "cn" ? "：游戏进国需要版号，难度完全不同。点上方「游戏」筛选可切换。" : "。"}</div>`;
    }
    html += rows.length ? rows.map(rowHtml).join("") : `<div class="empty-block">${meta.empty}</div>`;
  }
  el.innerHTML = html;
}

function renderHeroAndStats() {
  const date = dates[idx];
  const sel = $("#dateSel");
  if (sel) sel.value = date;
  setText("#statDays", dates.length);
  const prev = $("#prevDay"), next = $("#nextDay");
  if (prev) prev.disabled = idx <= 0;
  if (next) next.disabled = idx >= dates.length - 1;

  if (!dayData) return;
  const n = (t) => dayData.items.filter((a) => a.type === t).length;
  setText("#statNew", n("new"));
  setText("#statFresh", n("fresh"));
  setText("#statIn", dayData.items.filter((a) => directionOf(a) === "in").length);
  setText("#statOut", dayData.items.filter((a) => directionOf(a) === "out").length);
  setText("#statInLabel", `搬进${homeLabel()}`);
  setText("#statOutLabel", `搬出${homeLabel()}`);

  const panel = $("#heroPanel");
  if (!panel) return;
  const focus = filtered("new").slice(0, 3);
  panel.querySelector(".panel-body").innerHTML = focus.length
    ? focus.map((a) => `<div class="panel-row"><a href="${esc(storeUrl(a))}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="rk">${esc(rankText(a))}</span><span class="age">${a.age_days}天</span></div>`).join("")
    : `<div class="panel-empty">今日暂无新 App 冲榜</div>`;
  panel.querySelector(".panel-title").textContent = `今日焦点 · ${date}`;
}

async function selectDay(i) {
  idx = i;
  const date = dates[idx];
  $("#dateSel").value = date;
  $("#list").innerHTML = `<div class="skeleton-row"></div><div class="skeleton-row"></div>`;
  dayData = null;
  try {
    dayData = await loadDay(date);
  } catch (err) {
    $("#list").innerHTML = `<div class="empty-block">加载失败：${esc(err.message)}</div>`;
    return;
  }
  renderHeroAndStats();
  renderList();
}

// 我的市场变化时同步两个机会 Tab 与统计的文案
function syncHomeLabels() {
  const hl = homeLabel();
  const inBtn = document.querySelector('[data-tab="in"]');
  const outBtn = document.querySelector('[data-tab="out"]');
  if (inBtn) inBtn.textContent = `搬进${hl}`;
  if (outBtn) outBtn.textContent = `搬出${hl}`;
  setText("#statInLabel", `搬进${hl}`);
  setText("#statOutLabel", `搬出${hl}`);
}

async function init() {  const cfg = await jf("data/index.json");
  if (Array.isArray(cfg)) { dates = cfg; } else { dates = cfg.dates; regions = cfg.regions ?? []; }
  for (const r of regions) REGION_MAP[r.cc] = r;
  // 我的市场选择器
  const homeSel = $("#homeSel");
  if (homeSel) {
    homeSel.innerHTML = regions.map((r) => `<option value="${r.cc}"${r.cc === home ? " selected" : ""}>${r.label}</option>`).join("");
    homeSel.value = home;
    homeSel.addEventListener("change", () => {
      home = homeSel.value;
      localStorage.setItem("vw_home", home);
      syncHomeLabels();
      renderList(); renderHeroAndStats();
    });
  }
  syncHomeLabels();
  // 隐藏大厂开关（沃尔玛问题：知名公司上榜对选品没有参考价值）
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
      renderList(); renderHeroAndStats();
    });
  }
  // 区域筛选 chip 动态生成（与管道配置一致）
  $("#regionChips").innerHTML =
    `<button data-region="all" class="on">全部地区</button>` +
    regions.map((r) => `<button data-region="${r.cc}">${r.label}</button>`).join("");
  const sel = $("#dateSel");
  sel.innerHTML = dates.map((d) => `<option value="${d}">${d}</option>`).join("");
  sel.value = dates.at(-1);
  sel.addEventListener("change", () => selectDay(dates.indexOf(sel.value)));
  $("#prevDay")?.addEventListener("click", () => idx > 0 && selectDay(idx - 1));
  $("#nextDay")?.addEventListener("click", () => idx < dates.length - 1 && selectDay(idx + 1));

  $("#tabs")?.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    tab = b.dataset.tab;
    // 搬进中国视图：默认隐藏游戏（需版号），用户可手动切回
    if (tab === "in" && cat === "all") {
      cat = "app";
      document.querySelectorAll("#catChips button").forEach((x) => x.classList.toggle("on", x.dataset.cat === "app"));
    }
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
    renderList();
  });
  $("#regionChips")?.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    region = b.dataset.region;
    document.querySelectorAll("#regionChips button").forEach((x) => x.classList.toggle("on", x === b));
    renderList(); renderHeroAndStats();
  });
  $("#catChips")?.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    cat = b.dataset.cat;
    document.querySelectorAll("#catChips button").forEach((x) => x.classList.toggle("on", x === b));
    renderList(); renderHeroAndStats();
  });
  $("#search")?.addEventListener("input", (e) => { query = e.target.value; renderList(); });

  // 行内点击 App 名 → 站内详情弹窗（绕开 App Store 的区域劫持）
  $("#list")?.addEventListener("click", (e) => {
    const a = e.target.closest(".c-app a");
    if (!a || !a.href.includes("apps.apple.com")) return;
    const row = a.closest(".row");
    const id = row?.dataset.id, region = row?.dataset.region;
    if (!id) return;
    e.preventDefault();
    openDetail(id, region || "us");
  });

  const modal = $("#modal");
  const close = () => { modal.hidden = true; document.body.classList.remove("modal-open"); $("#modalBody").innerHTML = `<div class="loading-note">加载详情…</div>`; };
  $("#modalClose")?.addEventListener("click", close);
  $("#modalBackdrop")?.addEventListener("click", close);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) close(); });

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
          span.innerHTML = `<a href="https://apps.apple.com/${esc(r.cc)}/app/id${esc(String(id))}" target="_blank" rel="noopener">${esc(r.label)}</a>`;
        } else {
          span.textContent = `${r.label} 未上架`;
        }
      })
      .catch(() => { span.textContent = `${r.label} 查询失败`; });
  }
}
