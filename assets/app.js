// VibeWorthy 官网数据逻辑：日期切换 + 分类切换 + 地区筛选 + 搜索
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const storeUrl = (a) => a.url || `https://apps.apple.com/${a.region || "us"}/app/id${a.id}`;
const jf = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`); return r.json(); });

const CHART_NAMES = { grossing: "畅销榜", paid: "付费榜", free: "免费榜" };
const rankText = (a) => {
  const label = REGION_MAP[a.region]?.label ?? (a.region || "").toUpperCase();
  return `${label} ${CHART_NAMES[a.chart] || a.chart || ""} #${a.rank ?? "?"}`.trim();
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
let region = "all";
let query = "";
const REGION_MAP = {};

function ageOf(a) { return a.age_days ?? 9999; }

async function loadDay(date) {
  const [ne, arb] = await Promise.all([
    jf(`data/${date}/new-entrants.json`),
    jf(`data/${date}/arbitrage.json`).catch(() => ({ candidates: [] })),
  ]);
  const entrants = ne.new_entrants ?? [];
  const young = ne.young_on_charts ?? [];
  const hasYoungScan = young.length > 0;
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
    items.push({
      type: "arb", id: r.id, name: r.name, developer: r.developer, category: r.category,
      region: src, chart: "",
      rank: null, age_days: r.age_days, brand_new: false, freshly_verified: false,
      hint: r.arbitrage_hint, evidence: r.regions?.[src]?.evidence ?? "",
      links,
    });
  }
  return { items, hasYoungScan, entrantCount: entrants.length };
}

function rowHtml(a) {
  if (a.type === "arb") {
    const regionLinks = (a.links ?? [])
      .map((cc) => `<a class="region-link" href="https://apps.apple.com/${cc}/app/id${esc(a.id)}" target="_blank" rel="noopener">${esc(REGION_MAP[cc]?.label ?? cc)}</a>`)
      .join(" ");
    return `<div class="row">
      <div class="c-app"><a href="https://apps.apple.com/${esc(a.region || "us")}/app/id${esc(a.id)}" target="_blank" rel="noopener">${esc(a.name)}</a></div>
      <div class="c-cat">${esc(a.category ?? "-")}</div>
      <div class="c-dev">${esc(a.developer ?? "-")}</div>
      <div class="c-rank">${esc(a.evidence)}</div>
      <div class="c-age"></div>
      <div class="c-hint ${a.hint.includes("出海") ? "cn" : ""}">${esc(a.hint)}${regionLinks ? `<span class="region-links">已上架：${regionLinks}</span>` : ""}</div>
    </div>`;
  }
  return `<div class="row">
    <div class="c-app"><a href="${esc(storeUrl(a))}" target="_blank" rel="noopener">${esc(a.name)}</a> ${indieHtml(a)}</div>
    <div class="c-cat">${esc(a.category ?? "-")}</div>
    <div class="c-dev">${esc(a.developer ?? "-")}</div>
    <div class="c-rank">${esc(rankText(a))}</div>
    <div class="c-age">${ageHtml(a)}</div>
  </div>`;
}

function filtered(type) {
  if (!dayData) return [];
  const q = query.trim().toLowerCase();
  return dayData.items
    .filter((a) => (type === "all" || a.type === type))
    .filter((a) => region === "all" || a.region === region)
    .filter((a) => !q || [a.name, a.developer, a.category].some((f) => (f || "").toLowerCase().includes(q)))
    .sort((x, y) => (x.type === y.type || type !== "all" ? ageOf(x) - ageOf(y) : 0));
}

const TYPE_META = {
  new: { title: "新 App 冲榜", cls: "n-new", desc: "在榜且上架 ≤30 天", empty: "今日无" },
  fresh: { title: "赚钱信号", cls: "n-fresh", desc: "在榜且上架 31-90 天，三个月内被用户用钱投票", empty: "今日无" },
  arb: { title: "搬运机会", cls: "n-arb", desc: "一个区在榜、另一个区空缺，需人工复核", empty: "今日无命中" },
};

function renderList() {
  const el = $("#list");
  if (!dayData) { el.innerHTML = `<div class="loading-note">加载中…</div>`; return; }
  const groups = tab === "all" ? ["new", "fresh", "arb"] : [tab];
  let html = "";
  if (!dayData.hasYoungScan) {
    html += `<div class="day-note">该日为旧版管道数据，年轻 App 扫描未运行（09-03 起上线），仅显示搬运机会。</div>`;
  }
  for (const t of groups) {
    const rows = filtered(t);
    const meta = TYPE_META[t];
    html += `<div class="list-head"><b class="${meta.cls}">${meta.title}</b><span>${meta.desc} · ${rows.length}</span></div>`;
    html += rows.length ? rows.map(rowHtml).join("") : `<div class="empty-block">${meta.empty}</div>`;
  }
  el.innerHTML = html;
}

function renderHeroAndStats() {
  const date = dates[idx];
  $("#dateSel").value = date;
  $("#statDays").textContent = dates.length;
  $("#prevDay").disabled = idx <= 0;
  $("#nextDay").disabled = idx >= dates.length - 1;

  if (!dayData) return;
  const n = (t) => dayData.items.filter((a) => a.type === t).length;
  $("#statNew").textContent = n("new");
  $("#statFresh").textContent = n("fresh");
  $("#statArb").textContent = n("arb");

  const panel = $("#heroPanel");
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

async function init() {
  const cfg = await jf("data/index.json");
  if (Array.isArray(cfg)) { dates = cfg; } else { dates = cfg.dates; regions = cfg.regions ?? []; }
  for (const r of regions) REGION_MAP[r.cc] = r;
  // 区域筛选 chip 动态生成（与管道配置一致）
  $("#regionChips").innerHTML =
    `<button data-region="all" class="on">全部地区</button>` +
    regions.map((r) => `<button data-region="${r.cc}">${r.label}</button>`).join("");
  const sel = $("#dateSel");
  sel.innerHTML = dates.map((d) => `<option value="${d}">${d}</option>`).join("");
  sel.value = dates.at(-1);
  sel.addEventListener("change", () => selectDay(dates.indexOf(sel.value)));
  $("#prevDay").addEventListener("click", () => idx > 0 && selectDay(idx - 1));
  $("#nextDay").addEventListener("click", () => idx < dates.length - 1 && selectDay(idx + 1));

  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    tab = b.dataset.tab;
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
    renderList();
  });
  $("#regionChips").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    region = b.dataset.region;
    document.querySelectorAll("#regionChips button").forEach((x) => x.classList.toggle("on", x === b));
    renderList(); renderHeroAndStats();
  });
  $("#search").addEventListener("input", (e) => { query = e.target.value; renderList(); });

  await selectDay(dates.length - 1);
}

init().catch((err) => { $("#list").innerHTML = `<div class="empty-block">初始化失败：${esc(err.message)}（本地预览请用 http 服务打开）</div>`; });
