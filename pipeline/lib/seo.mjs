// 静态 SEO 页生成（零依赖）：把每日数据翻译成搜索引擎可抓取的 HTML。
//
// 背景：站点主体是「JS 拉 JSON 再渲染」（assets/app.js），爬虫只看得到骨架——全站
// 只有首页一个可索引 URL。这里在管道里把同一份数据落成静态 HTML：URL 稳定、每日
// 新增、互相内链、带结构化数据，也就是程序化 SEO（pSEO）的标准做法。
//
// 产出（全部落在数据卷 data/ 内，由 nginx 以干净 URL 暴露，见 docker/nginx.conf）：
//   data/pages/daily/<date>/index.html        每日归档页   → /daily/<date>/
//   data/pages/daily/index.html              日报总目录   → /daily/
//   data/pages/chart/<cc>/<chart>/index.html 榜单页       → /chart/<cc>/<chart>/
//   data/pages/chart/index.html              榜单总目录   → /chart/
//   data/pages/daily-counts.json             各日条目数（总目录用；放 alias 根外避免被当页面）
//   data/sitemap.xml                         sitemap      → /sitemap.xml
//   index.html 的 <!--SEO:DAILY:START-->…<!--SEO:DAILY:END--> 区间：首页「今日文字版」
//
// 合规：TrustMRR 的 AUP 禁止批量转载与「为 SEO 而生的公开数据页」。因此生成的页面里
// TrustMRR 条目只保留「项目名 + 分类 + 链回原站」，不落具体收入数值（数值仍在站内交互页）。
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REGIONS } from "../regions.mjs";
import { collectWeekly, rankDays } from "./newsletter.mjs";
import { parseFrontMatter, renderMarkdown } from "./markdown.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SITE = (process.env.SITE_URL ?? "https://vibeworthy.shenzjd.com").replace(/\/+$/, "");
// 生成器版本：写进 counts.json，升级后（改了模板/字段）历史页会在下次运行时自动重生成
const GEN = "seo-gen v1";
const GEN_MARK = `<!--${GEN}-->`;
const HOME_START = "<!--SEO:DAILY:START-->";
const HOME_END = "<!--SEO:DAILY:END-->";

const REGION_LABEL = Object.fromEntries(REGIONS.map((r) => [r.cc, r.label]));
const CHART_LABEL = { grossing: "畅销榜", paid: "付费榜", free: "免费榜" };
const CHART_ORDER = ["grossing", "paid", "free"];

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const readJson = async (p) => { try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; } };
const exists = async (p) => { try { await access(p); return true; } catch { return false; } };
const appUrl = (a) => a.url ?? `https://apps.apple.com/${a.region || a.source_region || "us"}/app/id${a.id}`;
const regionLabel = (cc) => REGION_LABEL[cc] ?? String(cc ?? "").toUpperCase();
const chartText = (a) => `${regionLabel(a.region)} ${CHART_LABEL[a.chart] ?? a.chart ?? ""} #${a.rank ?? "?"}`.trim();

// ===== 页面外壳 =====
function jsonLdScript(nodes) {
  const list = (nodes ?? []).filter(Boolean);
  if (!list.length) return "";
  const payload = list.length === 1 ? list[0] : { "@context": "https://schema.org", "@graph": list };
  // 数据里可能出现 </script>，JSON 化后再把 < 转义掉，避免提前闭合脚本标签
  return `<script type="application/ld+json">${JSON.stringify(payload).replace(/</g, "\\u003c")}</script>`;
}

function crumbsHtml(crumbs) {
  if (!crumbs?.length) return "";
  return `<nav class="seo-crumbs" aria-label="面包屑">${crumbs
    .map((c, i) => (i === crumbs.length - 1 ? `<span>${esc(c.name)}</span>` : `<a href="${esc(c.path)}">${esc(c.name)}</a><i>›</i>`))
    .join("")}</nav>`;
}

function shell({ title, description, path, body, jsonLd = [], crumbs = [] }) {
  const url = `${SITE}${path}`;
  const crumbNodes = crumbs.length
    ? [{
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: crumbs.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.name, item: `${SITE}${c.path}` })),
    }]
    : [];
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:site_name" content="VibeWorthy">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${SITE}/assets/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/style.css">
<link rel="stylesheet" href="/assets/seo.css">
<link rel="alternate" type="application/rss+xml" title="VibeWorthy · 新动态" href="${SITE}/data/new.xml">
<link rel="alternate" type="application/rss+xml" title="VibeWorthy · 赚钱信号" href="${SITE}/data/signals.xml">
<link rel="alternate" type="application/rss+xml" title="VibeWorthy · 搬运机会" href="${SITE}/data/arbitrage.xml">
<link rel="alternate" type="application/rss+xml" title="VibeWorthy · Web 动态" href="${SITE}/data/web.xml">
${jsonLdScript([...jsonLd, ...crumbNodes])}
</head>
<body class="seo-body">
${GEN_MARK}
<header class="seo-nav">
  <a class="seo-mark" href="/">Vibe<span>Worthy</span></a>
  <nav>
    <a href="/">今日情报</a>
    <a href="/weekly/">每周精选</a>
    <a href="/articles/">文章</a>
    <a href="/daily/">历史日报</a>
    <a href="/chart/">榜单存档</a>
  </nav>
</header>
<main class="seo-main">
${crumbsHtml(crumbs)}
${body}
</main>
<footer class="seo-foot">
  <p>数据来自 Apple 官方榜单 RSS 与 Search API、Hacker News、TrustMRR、Indie Hackers、Product Hunt、微信小游戏官方榜（应用宝）、抖音热榜，每天北京时间 04:00 自动抓取归档。赚钱证据分三档：<b>验证</b>（榜单上榜 / 支付渠道验证）· <b>自报</b>（Indie Hackers，未验证）· <b>估算</b>（榜单排名代理）。</p>
  <p class="seo-foot-links">
    <a href="/">今日情报</a> · <a href="/weekly/">每周精选</a> · <a href="/articles/">文章</a> · <a href="/daily/">历史日报</a> · <a href="/chart/">榜单存档</a> ·
    <a href="/data/new.xml">RSS·新动态</a> · <a href="/data/signals.xml">RSS·赚钱信号</a> ·
    <a href="/data/arbitrage.xml">RSS·搬运机会</a> · <a href="/data/web.xml">RSS·Web 动态</a>
  </p>
</footer>
</body>
</html>
`;
}

// ===== 条目渲染 =====
function appMeta(a) {
  return [
    a.category,
    a.developer,
    a.chart ? chartText(a) : null,
    a.region_count > 1 ? `另 ${a.region_count - 1} 个区在榜` : null,
    a.age_days != null ? `上架 ${a.age_days} 天` : null,
    a.is_game === true ? "游戏" : null,
    a.is_indie === true ? "疑似独立开发者" : null,
  ].filter(Boolean).map(esc).join(" · ");
}

function verdictNote(key, verdicts) {
  const v = verdicts?.[key];
  if (!v || v.v === "skip") return "";
  return `<em class="seo-v ${esc(v.v)}">${v.v === "build" ? "★ 建议做" : "△ 继续观察"}：${esc(v.why ?? "")}</em>`;
}

const appLi = (a, verdicts) =>
  `<li><a href="${esc(appUrl(a))}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="seo-meta">${appMeta(a)}</span>${verdictNote(`app:${a.id}`, verdicts)}</li>`;

function section({ title, id, desc, items, empty = "今日无。" }) {
  return `<section class="seo-sec"${id ? ` id="${id}"` : ""}>
<h2>${title}</h2>
${desc ? `<p class="seo-desc">${desc}</p>` : ""}
${items.length ? `<ul class="seo-list">${items.join("")}</ul>` : `<p class="seo-empty">${esc(empty)}</p>`}
</section>`;
}

// ===== 当日数据分组（页面与首页快照共用）=====
async function loadDayGroups(dataRoot, day, sources) {
  const has = (k) => !sources?.[k] || day >= sources[k];
  const opt = (k, f) => (has(k) ? readJson(join(dataRoot, day, f)) : Promise.resolve(null));
  const [ne, arb, hn, tm, ih, ph, wx, hw] = await Promise.all([
    readJson(join(dataRoot, day, "new-entrants.json")),
    opt("arbitrage", "arbitrage.json"),
    opt("show-hn", "show-hn.json"),
    opt("trustmrr", "trustmrr.json"),
    opt("indiehackers", "indiehackers.json"),
    opt("producthunt", "producthunt.json"),
    opt("wxyx", "wxyx.json"),
    opt("hotwords", "hotwords.json"),
  ]);

  const young = ne?.young_deduped ?? ne?.young_on_charts ?? [];
  const entrants = ne?.new_entrants ?? [];
  const youngIds = new Set(young.map((a) => `${a.region}:${a.id}`));
  const vis = (list) => list.filter((a) => a.tier !== "brand");
  const byAge = (x, y) => (x.age_days ?? 9999) - (y.age_days ?? 9999);

  const brandNew = vis(young.filter((a) => a.brand_new)).sort(byAge);
  const fresh = vis([
    ...young.filter((a) => !a.brand_new),
    ...entrants.filter((a) => a.freshly_verified && !a.brand_new && !youngIds.has(`${a.region}:${a.id}`)),
  ]).sort(byAge);
  const opps = (arb?.candidates ?? [])
    .filter((r) => r.arbitrage_hint)
    .sort((x, y) => (y.score ?? 0) - (x.score ?? 0));

  return {
    brandNew,
    fresh,
    opps,
    hiddenBrands: young.filter((a) => a.tier === "brand").length,
    wxBoard: wx?.bestsell ?? [],
    wxNew: wx?.signals?.new_games_faces ?? [],
    wxRise: wx?.signals?.risers ?? [],
    wxEnter: wx?.signals?.new_in_bestsell ?? [],
    wxCompared: wx?.compared_against ?? null,
    phItems: ph?.items ?? [],
    hnItems: hn?.items ?? [],
    ihFaces: ih?.signals?.new_faces ?? [],
    tmFaces: tm?.signals?.new_faces ?? [],
    tmMovers: tm?.signals?.revenue_movers ?? [],
    hotGame: (hw?.words ?? []).filter((w) => w.is_game_related),
    hotCount: (hw?.words ?? []).length,
  };
}

const countsOf = (g) => ({
  n: g.brandNew.length,
  f: g.fresh.length,
  arb: g.opps.length,
  mini: g.wxBoard.length,
  miniNew: g.wxNew.length + g.wxEnter.length,
  web: g.phItems.length + g.hnItems.length + g.ihFaces.length + g.tmFaces.length,
  hot: g.hotGame.length,
});

// ===== 每日归档页 =====
async function renderDailyPage({ dataRoot, day, sources, verdicts, prevDay, nextDay }) {
  const g = await loadDayGroups(dataRoot, day, sources);
  const c = countsOf(g);
  const title = `${day} 每日情报：新 App 冲榜 ${c.n} 款 · 赚钱信号 ${c.f} 款 · 跨区搬运 ${c.arb} 条`;
  const description =
    `VibeWorthy ${day} 日报：8 个地区 App Store 榜单里 ${c.n} 款上架 30 天内的新 App 冲进榜单、` +
    `${c.f} 款 90 天内站稳畅销/付费榜、${c.arb} 条跨区搬运机会` +
    (c.mini ? `、微信小游戏在榜 ${c.mini} 款` : "") +
    `。数据来自 Apple 官方榜单、应用宝、Product Hunt、Hacker News、TrustMRR、Indie Hackers、抖音热榜。`;
  const path = `/daily/${day}/`;

  const nav = `<div class="seo-daynav">
  ${prevDay ? `<a href="/daily/${prevDay}/">← ${prevDay}</a>` : `<span class="off">← 前一天</span>`}
  <a href="/daily/">全部日报</a>
  <a href="/weekly/${isoWeek(day)}/">本周精选</a>
  ${nextDay ? `<a href="/daily/${nextDay}/">${nextDay} →</a>` : `<span class="off">后一天 →</span>`}
</div>`;

  const lead = `<h1>VibeWorthy 每日情报 · ${esc(day)}</h1>
<p class="seo-lead">今天在 8 个热门地区（美国 / 中国 / 日本 / 韩国 / 台湾 / 香港 / 英国 / 德国）的 App Store 榜单里，
共 <b>${c.n}</b> 款上架 30 天内的新 App 冲进榜单、<b>${c.f}</b> 款上架 90 天内站稳畅销榜或付费榜（收入的最强代理信号）、
<b>${c.arb}</b> 条跨区搬运机会（一区在榜、另一区空缺）${c.mini ? `；微信小游戏畅销榜在榜 <b>${c.mini}</b> 款` : ""}。
知名公司产品（大厂）默认不计入，因为仿它没有参考价值。${g.hiddenBrands ? `今日另有 ${g.hiddenBrands} 款大厂产品在榜，已隐藏。` : ""}</p>`;

  const sections = [
    section({
      title: `🆕 新 App 冲榜（上架 ≤30 天，${c.n} 款）`,
      id: "new",
      desc: "刚上线就有人买单——这是「需求真实存在」的最早证据。",
      items: g.brandNew.slice(0, 120).map((a) => appLi(a, verdicts)),
      empty: "今日没有上架 30 天内的新 App 冲进榜单。",
    }),
    section({
      title: `🔥 赚钱信号（上架 31–90 天，${c.f} 款）`,
      id: "money",
      desc: "付费榜看直接收入、畅销榜看内购流水——上榜即用户在用钱投票。免费榜只代表下载量，不计入本组。",
      items: g.fresh.slice(0, 120).map((a) => appLi(a, verdicts)),
      empty: "今日没有 90 天内上架的 App 在榜。",
    }),
    section({
      title: `🌍 跨区搬运机会（${c.arb} 条，按可执行度降序）`,
      id: "arbitrage",
      desc: "一个区在榜、另一些区查不到上架记录。未上架 ≠ 没人做过（可能已下架或改名），动手前请人工复核。",
      items: g.opps.slice(0, 40).map((r) => {
        const present = Object.entries(r.regions ?? {}).filter(([, v]) => v.available === true).map(([cc]) => regionLabel(cc));
        const missing = Object.entries(r.regions ?? {}).filter(([, v]) => v.available === false).map(([cc]) => regionLabel(cc));
        return `<li><a href="https://apps.apple.com/${esc(r.source_region ?? "us")}/app/id${esc(r.id)}" target="_blank" rel="noopener">${esc(r.name)}</a>
<span class="seo-meta">可执行度 ${esc(r.score ?? "-")}/10 · ${esc(r.category ?? "-")} · ${esc(r.developer ?? "-")} · 上架 ${esc(r.age_days ?? "?")} 天</span>
<span class="seo-meta">已上架：${esc(present.join("、") || "-")} · 未上架：${esc(missing.join("、") || "-")}</span>
<em class="seo-v">${esc(r.arbitrage_hint)}</em>${verdictNote(`arb:${r.id}`, verdicts)}</li>`;
      }),
      empty: "今日没有命中跨区空缺。",
    }),
    section({
      title: `🎮 微信小游戏（畅销榜在榜 ${c.mini} 款 / 新进榜 ${g.wxEnter.length + g.wxNew.length} 款）`,
      id: "mini",
      desc: "腾讯应用宝官方榜快照。畅销榜只出名次、不出流水，属「排名 = 收入代理」的估算档信号。",
      items: [
        ...g.wxEnter.slice(0, 10).map((x) => miniLi(x, "新进畅销榜")),
        ...g.wxRise.slice(0, 10).map((x) => miniLi(x, `跃升 ${x.prev_rank}→${x.rank}`)),
        ...g.wxBoard.slice(0, 30).map((x) => miniLi(x, `畅销榜 #${x.rank}`)),
        ...g.wxNew.filter((x) => !g.wxBoard.some((b) => b.pkg_name === x.pkg_name)).slice(0, 10).map((x) => miniLi(x, `新游榜 #${x.rank}`)),
      ],
      empty: "今日未抓取到小游戏榜单。",
    }),
    section({
      title: `🌐 Web 产品动态（${c.web} 条）`,
      id: "web",
      desc: "Product Hunt / Show HN 是社区自荐与热度（热度 ≠ 收入）；Indie Hackers 收入为开发者自报（未验证）。",
      items: [
        ...g.tmFaces.slice(0, 10).map((s) => tmLi(s, "新面孔")),
        ...g.tmMovers.slice(0, 10).map((s) => tmLi(s, "收入变动")),
        ...g.phItems.slice(0, 15).map((p) => `<li><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a><span class="seo-meta">Product Hunt${p.tagline ? ` · ${esc(p.tagline)}` : ""}</span></li>`),
        ...g.hnItems.slice(0, 15).map((h) => `<li><a href="${esc(h.url ?? h.hn_url)}" target="_blank" rel="noopener">${esc(h.name)}</a><span class="seo-meta">Show HN · ${esc(h.points ?? 0)} 分 · ${esc(h.comments ?? 0)} 评</span><a class="seo-src" href="${esc(h.hn_url)}" target="_blank" rel="noopener">讨论帖 ↗</a></li>`),
        ...g.ihFaces.slice(0, 10).map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><span class="seo-meta">Indie Hackers 自报${s.revenue_monthly != null ? ` $${esc(s.revenue_monthly)}/mo（未验证）` : "（未验证）"}${s.tagline ? ` · ${esc(s.tagline)}` : ""}</span></li>`),
      ],
      empty: "今日未抓取到 Web 源。",
    }),
    section({
      title: `🔍 抖音游戏热词（${c.hot} 条 / 热榜共 ${g.hotCount} 条）`,
      id: "hotwords",
      desc: "全站热榜里浮出的游戏/小游戏相关词——玩家在搜什么，选题风向参考（热度 ≠ 收入）。",
      items: g.hotGame.slice(0, 30).map((w) => `<li><span>${esc(w.word)}</span><span class="seo-meta">热榜 #${esc(w.rank)} · 热值 ${esc(Number(w.hot_value ?? 0).toLocaleString("en-US"))}</span></li>`),
      empty: "今日没有游戏相关词上抖音热榜。",
    }),
  ].join("\n");

  const jsonLd = [{
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: `VibeWorthy 每日情报 · ${day}`,
    url: `${SITE}${path}`,
    numberOfItems: c.n + c.f + c.arb,
    itemListElement: [...g.brandNew, ...g.fresh].slice(0, 30).map((a, i) => ({
      "@type": "ListItem", position: i + 1, name: a.name, url: appUrl(a),
    })),
  }];

  const body = [
    lead,
    nav,
    `<p class="seo-more"><a href="/">看今日交互版情报 →</a> · <a href="/chart/">8 区榜单存档</a> · <a href="/daily/${day}/">本页永久链接</a></p>`,
    sections,
    `<p class="seo-note">口径与边界：「疑似独立开发者」按开发者名下 App 数 ≤2 自动推断（重名会误判）；跨区「未上架」不等于没人搬运过；抖音月榜为 ADX 口径经 GameLook 摘要引用。结论标签（★ 建议做 / △ 继续观察）由管道对近 28 天历史聚合后给出，规则是启发式，强信号 ≠ 保证。</p>`,
    nav,
  ].join("\n");

  return { html: shell({ title, description, path, body, jsonLd, crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "历史日报", path: "/daily/" }, { name: day, path }] }), counts: c, total: c.n + c.f + c.arb };
}

function miniLi(g, label) {
  const delta = g.is_new ? " 🆕 新进" : (g.rank_delta ?? 0) > 0 ? ` ↑${g.rank_delta}` : (g.rank_delta ?? 0) < 0 ? ` ↓${-g.rank_delta}` : "";
  return `<li><a href="${esc(g.url ?? "#")}" target="_blank" rel="noopener">${esc(g.name)}</a><span class="seo-meta">${esc(label)}${delta}${g.developer ? ` · ${esc(g.developer)}` : ""}</span></li>`;
}

// TrustMRR 按 AUP 只做摘要引用：不落收入数值，一律链回原站
const tmLi = (s, kind) =>
  `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><span class="seo-meta">TrustMRR ${esc(kind)} · ${esc(s.category ?? "Web 产品")} · 收入经支付渠道验证（数值见原站）</span></li>`;

// ===== 日报总目录 =====
function renderArchivePage({ dates, counts }) {
  const rows = [...dates].reverse().map((d) => {
    const c = counts[d];
    const meta = c
      ? `新 App ${c.n} · 赚钱信号 ${c.f} · 搬运机会 ${c.arb}${c.mini ? ` · 小游戏 ${c.mini}` : ""}`
      : "条目数未记录";
    return `<li><a href="/daily/${d}/">${d}</a><span class="seo-meta">${esc(meta)}</span></li>`;
  });
  const title = `历史日报：${dates.length} 天的 App 榜单情报归档`;
  const description = `VibeWorthy 全部每日情报归档（共 ${dates.length} 天）：每天的新 App 冲榜、被验证的赚钱信号、跨区搬运机会与微信小游戏排行，可回溯查询。`;
  const body = `<h1>VibeWorthy 每日情报 · 历史日报</h1>
<p class="seo-lead">这里按日期归档了每天的完整情报：8 个地区 App Store 榜单里的新 App 冲榜（上架 ≤30 天）、
被验证的赚钱信号（90 天内站稳畅销/付费榜）、跨区搬运机会、微信小游戏畅销榜与新游榜、以及 Product Hunt / Show HN /
TrustMRR / Indie Hackers 的 Web 产品动态。数据每天北京时间 04:00 自动归档，归档页永久保留，可按日期回溯。</p>
<ul class="seo-arch">${rows.join("")}</ul>
<p class="seo-more"><a href="/chart/">8 区榜单存档 →</a> · <a href="/">今日交互版 →</a></p>`;
  return shell({
    title, description, path: "/daily/", body,
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: title,
      url: `${SITE}/daily/`,
      numberOfItems: dates.length,
      hasPart: [...dates].reverse().slice(0, 50).map((d) => ({ "@type": "WebPage", name: `${d} 每日情报`, url: `${SITE}/daily/${d}/` })),
    }],
    crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "历史日报", path: "/daily/" }],
  });
}

// ===== 榜单页 =====
async function latestChartFile(dataRoot, dates, cc) {
  for (const d of [...dates].reverse()) {
    const p = join(dataRoot, d, `charts-${cc}.json`);
    if (await exists(p)) return { day: d, data: await readJson(p) };
  }
  return null;
}

async function renderChartPage({ found, cc, chart, verdicts, fallbackDay }) {
  const rows = found?.data?.[chart] ?? [];
  const day = found?.day ?? fallbackDay ?? "";
  const region = regionLabel(cc);
  const chartCn = CHART_LABEL[chart] ?? chart;
  const title = `${region} App Store ${chartCn} Top${rows.length}（${day}）`;
  const description = `${day} 更新的 ${region} App Store ${chartCn}完整榜单（Top${rows.length}）：含名次、开发者、分类与 App Store 链接。${chartCn === "畅销榜" ? "畅销榜反映内购流水，是「用户在用钱投票」的最强公开信号。" : chartCn === "付费榜" ? "付费榜反映直接付费收入。" : "免费榜反映下载量，不代表收入。"}数据来自 Apple 官方榜单，每天北京时间 04:00 更新。`;
  const path = `/chart/${cc}/${chart}/`;

  const others = CHART_ORDER.filter((x) => x !== chart)
    .map((x) => `<a href="/chart/${cc}/${x}/">${region}${CHART_LABEL[x]}</a>`).join(" · ");
  const regionsNav = REGIONS.map((r) => `<a href="/chart/${r.cc}/${chart}/">${r.label}${chartCn}</a>`).join(" · ");

  const body = `<h1>${esc(region)} App Store ${esc(chartCn)} · Top${rows.length}</h1>
<p class="seo-lead">${esc(day)} 快照。${chartCn === "畅销榜"
    ? "畅销榜按 App 内购流水排名，是公开渠道里最接近「真实收入」的信号——但官方只出名次、不出金额。"
    : chartCn === "付费榜" ? "付费榜按下载付费收入排名，看的是「直接掏钱买」。" : "免费榜按下载量排名，只代表有多少人用，不代表有人付钱。"}
榜单里的新面孔与上架天数变化，会进入每日情报的「新 App 冲榜」与「赚钱信号」两档。</p>
<p class="seo-more">其他榜单：${others} · <a href="/chart/">全部 8 区榜单</a> · <a href="/daily/${esc(day)}/">${esc(day)} 日报</a></p>
<ol class="seo-rank">${rows.map((a) => `<li><b class="seo-rk">${esc(a.rank)}</b><a href="https://apps.apple.com/${esc(cc)}/app/id${esc(a.id)}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="seo-meta">${esc(a.developer ?? "-")} · ${esc(a.category ?? "-")}${a.releaseDate ? ` · 上架 ${esc(String(a.releaseDate).slice(0, 10))}` : ""}</span>${verdictNote(`app:${a.id}`, verdicts)}</li>`).join("")}</ol>
<p class="seo-more">切换地区：${regionsNav}</p>`;

  return shell({
    title, description, path, body,
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: title,
      url: `${SITE}${path}`,
      numberOfItems: rows.length,
      itemListElement: rows.slice(0, 50).map((a, i) => ({ "@type": "ListItem", position: i + 1, name: a.name, url: `https://apps.apple.com/${cc}/app/id${a.id}` })),
    }],
    crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "榜单存档", path: "/chart/" }, { name: `${region}${chartCn}`, path }],
  });
}

function renderChartIndexPage() {
  const title = "8 个地区 App Store 榜单存档（畅销榜 / 付费榜 / 免费榜 Top100）";
  const description = "美国、中国、日本、韩国、台湾、香港、英国、德国的 App Store 畅销榜、付费榜、免费榜 Top100 每日快照：名次、开发者、分类与链接。数据来自 Apple 官方榜单，每天更新。";
  const blocks = REGIONS.map((r) => `<div class="seo-card">
<h3>${esc(r.label)}</h3>
<ul class="seo-links">${CHART_ORDER.map((c) => `<li><a href="/chart/${r.cc}/${c}/">${esc(r.label)} App Store ${CHART_LABEL[c]} Top100</a></li>`).join("")}</ul>
</div>`).join("");
  const body = `<h1>App Store 榜单存档 · 8 个地区</h1>
<p class="seo-lead">覆盖美国 / 中国 / 日本 / 韩国 / 台湾 / 香港 / 英国 / 德国 8 个热门地区的 App Store 三大榜单
（畅销榜 / 付费榜 / 免费榜）Top100 每日快照。畅销榜与付费榜上榜本身就是赚钱证据；把同一款 App 放到 8 个区横着看，
就能发现「一区在榜、另一区空缺」的跨区搬运机会——这是 VibeWorthy 的核心差异化数据。每天北京时间 04:00 更新。</p>
<div class="seo-cards">${blocks}</div>
<p class="seo-more"><a href="/daily/">按日期看历史日报 →</a> · <a href="/">今日交互版 →</a></p>`;
  return shell({
    title, description, path: "/chart/", body,
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: title,
      url: `${SITE}/chart/`,
      numberOfItems: REGIONS.length * CHART_ORDER.length,
    }],
    crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "榜单存档", path: "/chart/" }],
  });
}

// ===== 周报页（跨日聚合：在榜天数是日流给不出的复利信号）=====
function isoWeek(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3); // 移到本周四，ISO 周归属看周四
  const year = d.getUTCFullYear();
  const firstThu = new Date(Date.UTC(year, 0, 4));
  firstThu.setUTCDate(firstThu.getUTCDate() - ((firstThu.getUTCDay() + 6) % 7) + 3);
  const week = 1 + Math.round((d - firstThu) / 604800000);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

// 按 ISO 周把日期分组（同一周内的日期 → 一个页面）
function groupByWeek(dates) {
  const weeks = new Map();
  for (const d of dates) {
    const k = isoWeek(d);
    if (!weeks.has(k)) weeks.set(k, []);
    weeks.get(k).push(d);
  }
  return weeks;
}

const appWeekLi = (x, verdicts) => `<li><a href="${esc(appUrl(x.app))}" target="_blank" rel="noopener">${esc(x.app.name)}</a>
<span class="seo-meta">本周在榜 <b>${x.days}</b> 天 · 最好 ${regionLabel(x.app.region)} ${CHART_LABEL[x.app.chart] ?? x.app.chart ?? ""} #${x.best_rank} · 上架 ${esc(x.app.age_days ?? "?")} 天 · ${esc(x.app.category ?? "-")}${x.app.developer ? ` · ${esc(x.app.developer)}` : ""}${x.app.is_indie === true ? " · 疑似独立开发者" : ""}</span>${verdictNote(`app:${x.app.id}`, verdicts)}</li>`;

async function renderWeeklyPage({ dataRoot, key, days, verdicts, current }) {
  const g = await collectWeekly(dataRoot, days);
  const freshRows = rankDays(g.fresh);
  const moneyRows = rankDays(g.money);
  const arbRows = [...g.arb.values()].sort((x, y) => (y.score ?? 0) - (x.score ?? 0));
  const wxRows = [...g.wxGames.values()].sort((a, b) => b.days - a.days || (a.best_rank ?? 999) - (b.best_rank ?? 999));
  const range = days.length > 1 ? `${days[0]} ~ ${days.at(-1)}` : days[0];
  const title = `${range} 每周精选：${freshRows.length} 款新 App 冲榜 / ${moneyRows.length} 款赚钱信号 / ${arbRows.length} 条搬运机会`;
  const description =
    `VibeWorthy 每周精选（${range}）：从 ${days.length} 天快照跨日去重聚合——${freshRows.length} 款上架 30 天内的新 App 冲进榜单、` +
    `${moneyRows.length} 款 90 天内站稳畅销/付费榜、${arbRows.length} 条跨区搬运机会` +
    (wxRows.length ? `、微信小游戏在榜 ${wxRows.length} 款` : "") +
    `。按「本周在榜天数」排序——连续在榜比单日上榜强得多。`;
  const path = `/weekly/${key}/`;

  const notes = current
    ? `<p class="seo-note">本周尚未结束：本页会随每日管道继续更新，到下周一冻结为最终版。</p>`
    : "";

  const body = `<h1>VibeWorthy 每周精选 · ${esc(key)}（${esc(range)}）</h1>
<p class="seo-lead">这一页把 ${days.length} 天的快照跨日聚合、去重后排序。核心指标是<b>本周在榜天数</b>——
连续 ${days.length} 天都在榜（而不是单日冒头）说明增长不是偶然；榜单名次取本周最好的一次。
${freshRows.length} 款新 App、${moneyRows.length} 款赚钱信号、${arbRows.length} 条搬运机会${wxRows.length ? `、${wxRows.length} 款微信小游戏在榜` : ""}。</p>
<p class="seo-more">本窗口日报：${days.map((d) => `<a href="/daily/${d}/">${d}</a>`).join(" · ")} · <a href="/weekly/">全部周报</a></p>
${section({
    title: `🆕 新 App 冲榜（去重后 ${freshRows.length} 款，按本周在榜天数）`,
    id: "new",
    desc: "上架 ≤30 天就冲进榜单。在榜天数越多，越说明不是一次偶然的推荐位。",
    items: freshRows.slice(0, 20).map((x) => appWeekLi(x, verdicts)),
    empty: "本周没有新 App 冲榜。",
  })}
${section({
    title: `🔥 赚钱信号（去重后 ${moneyRows.length} 款，按本周在榜天数）`,
    id: "money",
    desc: "上架 31–90 天、稳定待在付费榜或畅销榜——真金白银的持续验证，不是单日尖峰。",
    items: moneyRows.slice(0, 20).map((x) => appWeekLi(x, verdicts)),
    empty: "本周没有赚钱信号。",
  })}
${section({
    title: `🌍 跨区搬运机会（去重后 ${arbRows.length} 条，按可执行度）`,
    id: "arbitrage",
    desc: "整周取每个 App 可执行度最高的一次快照。未上架 ≠ 没人做过，动手前请人工复核。",
    items: arbRows.slice(0, 15).map((r) => `<li><a href="https://apps.apple.com/${esc(r.source_region ?? "us")}/app/id${esc(r.id)}" target="_blank" rel="noopener">${esc(r.name)}</a>
<span class="seo-meta">可执行度 ${esc(r.score ?? "-")}/10 · ${esc(r.category ?? "-")} · ${esc(r.developer ?? "-")}</span>
<em class="seo-v">${esc(r.arbitrage_hint)}</em>${verdictNote(`arb:${r.id}`, verdicts)}</li>`),
    empty: "本周没有命中跨区空缺。",
  })}
${section({
    title: `🎮 微信小游戏（本周在榜 ${wxRows.length} 款）`,
    id: "mini",
    desc: "应用宝官方畅销榜快照，按本周在榜天数排序。畅销榜只出名次、不出流水，属估算档的收入代理信号。",
    items: [
      ...wxRows.slice(0, 12).map((r) => `<li><a href="${esc(r.game.url ?? "#")}" target="_blank" rel="noopener">${esc(r.game.name)}</a>
<span class="seo-meta">本周在榜 <b>${r.days}</b> 天 · 当前 #${esc(r.game.rank)} · 最好 #${esc(r.best_rank)}${r.game.developer ? ` · ${esc(r.game.developer)}` : ""}</span>
<span class="seo-meta">${r.new_confirmed ? "本周新进榜" : r.latest_delta == null ? "" : r.latest_delta > 0 ? `较上次 ↑${r.latest_delta}` : r.latest_delta < 0 ? `较上次 ↓${-r.latest_delta}` : "较上次持平"}</span></li>`),
      ...(g.dyw?.top10 ?? []).slice(0, 10).map((n, i) => `<li><span>${esc(n)}</span><span class="seo-meta">抖音小游戏月榜 #${i + 1}（${esc(g.dyw.month)}，ADX 口径）</span></li>`),
    ],
    empty: "本周未抓取到小游戏榜单。",
  })}
${(() => {
    const tm = [...g.tmNew.values()].map((x) => x.item).slice(0, 10);
    const ih = [...g.ih.values()].map((x) => x.item).filter((s) => (s.revenue_monthly ?? 0) >= 100).slice(0, 10);
    const hn = [...g.hn.values()].map((x) => x.item).sort((a, b) => (b.points ?? 0) - (a.points ?? 0)).slice(0, 10);
    const ph = [...g.ph.values()].map((x) => x.item).slice(0, 10);
    return section({
      title: `🌐 Web 产品动态（${tm.length + ih.length + hn.length + ph.length} 条）`,
      id: "web",
      desc: "TrustMRR 收入经支付渠道验证（按 AUP 只做摘要引用、不转载数值，链回原站）；Indie Hackers 为开发者自报（未验证）；Show HN / Product Hunt 是社区热度（热度 ≠ 收入）。",
      items: [
        ...tm.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><span class="seo-meta">TrustMRR 本周新面孔 · ${esc(s.category ?? "Web 产品")} · 收入经支付渠道验证（数值见原站）</span></li>`),
        ...ih.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a><span class="seo-meta">Indie Hackers 自报 $${esc(s.revenue_monthly)}/mo（未验证）${s.tagline ? ` · ${esc(s.tagline)}` : ""}</span></li>`),
        ...hn.map((h) => `<li><a href="${esc(h.url ?? h.hn_url)}" target="_blank" rel="noopener">${esc(h.name)}</a><span class="seo-meta">Show HN · ${esc(h.points ?? 0)} 分 · ${esc(h.comments ?? 0)} 评</span></li>`),
        ...ph.map((p) => `<li><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a><span class="seo-meta">Product Hunt${p.tagline ? ` · ${esc(p.tagline)}` : ""}</span></li>`),
      ],
      empty: "本周未抓取到 Web 源。",
    });
  })()}
${g.tips.size ? section({
    title: `☕ 打赏信号（${g.tips.size} 个站点挂公开打赏渠道）`,
    id: "tips",
    desc: "不付费也能用、却仍有人自愿掏钱——比订单更干净的需求信号。公开打赏 ≠ 全部收入。",
    items: [...g.tips.values()].map(({ item: f }) => `<li><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.domain)}</a><span class="seo-meta">${esc(f.found.map((c) => c.platform).join(" / "))}</span></li>`),
  }) : ""}
<p class="seo-note">口径：同一 App 多区在榜只算一款；知名公司产品（大厂）不计入；「疑似独立开发者」按开发者名下 App 数 ≤2 自动推断（重名会误判）；抖音小游戏月榜为 ADX 口径经 GameLook 摘要引用。结论标签由管道对近 28 天历史聚合后给出，是启发式规则，强信号 ≠ 保证。</p>
${notes}`;

  return {
    html: shell({
      title, description, path, body,
      jsonLd: [{
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: `VibeWorthy 每周精选 · ${range}`,
        url: `${SITE}${path}`,
        numberOfItems: freshRows.length + moneyRows.length + arbRows.length,
        itemListElement: [...freshRows, ...moneyRows].slice(0, 30).map((x, i) => ({
          "@type": "ListItem", position: i + 1, name: x.app.name, url: appUrl(x.app),
        })),
      }],
      crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "每周精选", path: "/weekly/" }, { name: key, path }],
    }),
    counts: { fresh: freshRows.length, money: moneyRows.length, arb: arbRows.length, wx: wxRows.length },
  };
}

function renderWeeklyIndexPage({ weeks, counts }) {
  const rows = [...weeks.entries()].reverse().map(([key, days]) => {
    const c = counts[key];
    const range = days.length > 1 ? `${days[0]} ~ ${days.at(-1)}` : days[0];
    const meta = c
      ? `新 App ${c.fresh} · 赚钱信号 ${c.money} · 搬运机会 ${c.arb}${c.wx ? ` · 小游戏 ${c.wx}` : ""}`
      : `${days.length} 天快照`;
    return `<li><a href="/weekly/${key}/">${key}（${range}）</a><span class="seo-meta">${esc(meta)}</span></li>`;
  });
  const title = `每周精选：${weeks.size} 周 App 榜单情报汇总`;
  const description = `VibeWorthy 每周精选归档（共 ${weeks.size} 周）：把每天的榜单快照跨日去重聚合，按「本周在榜天数」排序——哪些新 App 是持续在榜而非单日冒头、哪些跨区搬运机会整周反复出现、哪些微信小游戏稳定占据畅销榜。`;
  const body = `<h1>VibeWorthy 每周精选 · 全部周报</h1>
<p class="seo-lead">日报看「今天发生了什么」，周报看「什么在持续发生」。这一层把一周的每日快照跨日去重，
按<b>本周在榜天数</b>排序：连续多天在榜的信号，远比单日冲榜可信；跨区搬运机会也按整周最高可执行度取一次。
周报同时是邮件版「每周精选」的原型——未来付费单元就是在这里面人工精选 3–5 条。</p>
<ul class="seo-arch">${rows.join("")}</ul>
<p class="seo-more"><a href="/daily/">按日期看日报 →</a> · <a href="/chart/">8 区榜单存档 →</a> · <a href="/">今日交互版 →</a></p>`;
  return shell({
    title, description, path: "/weekly/", body,
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: title,
      url: `${SITE}/weekly/`,
      numberOfItems: weeks.size,
      hasPart: [...weeks.keys()].reverse().slice(0, 50).map((k) => ({ "@type": "WebPage", name: `${k} 每周精选`, url: `${SITE}/weekly/${k}/` })),
    }],
    crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "每周精选", path: "/weekly/" }],
  });
}

// ===== 内容层：手写文章（content/*.md，front matter 驱动）=====
// 为什么需要：pSEO 页面覆盖的是「榜单 / 日期」这类长尾，但拿不到外链、也建立不了专业可信度。
// 文章是唯一能被别人主动链接的资产，所以它与数据页是两条腿。
async function loadArticles(contentDir) {
  const files = (await readdir(contentDir, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name);
  const out = [];
  for (const f of files) {
    const raw = await readFile(join(contentDir, f), "utf8").catch(() => null);
    if (raw == null) continue;
    const { meta, body } = parseFrontMatter(raw);
    // 缺 title 或标了 draft: true 的文件一律不发布（草稿放 content/drafts/ 更稳妥）
    if (!meta.title || String(meta.draft).toLowerCase() === "true") continue;
    const slug = f.replace(/\.md$/, "");
    const chars = body.replace(/\s/g, "").length;
    out.push({
      slug,
      title: meta.title,
      date: meta.date ?? "",
      description: meta.description ?? "",
      tags: (meta.tags ?? "").split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      html: renderMarkdown(body),
      minutes: Math.max(1, Math.round(chars / 400)),
      path: `/articles/${slug}/`,
    });
  }
  return out.sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.slug.localeCompare(b.slug));
}

const articleJsonLd = (a) => ({
  "@context": "https://schema.org",
  "@type": "Article",
  headline: a.title,
  description: a.description || a.title,
  inLanguage: "zh-CN",
  mainEntityOfPage: `${SITE}${a.path}`,
  ...(a.date ? { datePublished: a.date, dateModified: a.date } : {}),
  ...(a.tags.length ? { keywords: a.tags.join(", ") } : {}),
  author: { "@type": "Organization", name: "VibeWorthy", url: `${SITE}/` },
  publisher: { "@type": "Organization", name: "VibeWorthy", logo: { "@type": "ImageObject", url: `${SITE}/assets/favicon.svg` } },
});

// 文章结尾的「边看边验」：把内容流量导向数据页（内链同时也是给爬虫的路径）
const RELATED_LINKS = `<div class="seo-more seo-related">边看边验：<a href="/weekly/">每周精选</a>（本周持续在榜的信号） · <a href="/daily/">历史日报</a> · <a href="/chart/">8 区榜单存档</a></div>`;

function renderArticlePage({ a, prev, next }) {
  const body = `<article class="seo-article">
<h1>${esc(a.title)}</h1>
<p class="seo-article-meta">${a.date ? `<time datetime="${esc(a.date)}">${esc(a.date)}</time> · ` : ""}阅读约 ${a.minutes} 分钟${a.tags.length ? ` · ${a.tags.map((t) => esc(t)).join(" / ")}` : ""}</p>
${a.description ? `<p class="seo-lead">${esc(a.description)}</p>` : ""}
<div class="seo-prose">
${a.html}
</div>
</article>
${RELATED_LINKS}
<div class="seo-daynav">
  ${prev ? `<a href="${prev.path}">← ${esc(prev.title)}</a>` : `<span class="off">← 没有更新的文章</span>`}
  <a href="/articles/">全部文章</a>
  ${next ? `<a href="${next.path}">${esc(next.title)} →</a>` : `<span class="off">没有更早的文章 →</span>`}
</div>`;
  return shell({
    title: `${a.title} - VibeWorthy`,
    description: a.description || a.title,
    path: a.path,
    body,
    jsonLd: [articleJsonLd(a)],
    crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "文章", path: "/articles/" }, { name: a.title, path: a.path }],
  });
}

function renderArticlesHubPage({ articles }) {
  const rows = articles.map((a) => `<li>
<a class="seo-post-title" href="${a.path}">${esc(a.title)}</a>
<span class="seo-meta">${esc(a.date)} · 阅读约 ${a.minutes} 分钟${a.tags.length ? ` · ${a.tags.map((t) => esc(t)).join(" / ")}` : ""}</span>
${a.description ? `<p class="seo-empty">${esc(a.description)}</p>` : ""}</li>`).join("");
  const title = "文章：App 榜单选品与跨区搬运的方法论";
  const description = `VibeWorthy 的方法论文章：怎么用公开榜单判断一个 App 是不是真在赚钱、跨区搬运怎么找市场空缺、以及用榜单数据做选品时最容易踩的坑。全部基于本站每天在跑的公开数据管道。`;
  const body = `<h1>文章 · 用公开数据做选品</h1>
<p class="seo-lead">这些文章解释的是本站数据页背后的判断标准：榜单名次到底在测什么、哪些信号算赚钱证据、
跨区上架矩阵怎么读、以及哪些看起来像机会的东西其实是陷阱。
所有结论都来自每天在跑的公开数据管道，不做「爆款预测」这类无法验证的判断。</p>
<ul class="seo-posts">${rows || `<li><p class="seo-empty">还没有文章。</p></li>`}</ul>
<p class="seo-more">配套数据页：<a href="/weekly/">每周精选</a> · <a href="/daily/">历史日报</a> · <a href="/chart/">8 区榜单存档</a> · <a href="/">今日交互版</a></p>`;
  return shell({
    title, description, path: "/articles/", body,
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "Blog",
      name: "VibeWorthy 文章",
      url: `${SITE}/articles/`,
      inLanguage: "zh-CN",
      blogPost: articles.map((a) => ({
        "@type": "BlogPosting", headline: a.title, url: `${SITE}${a.path}`, ...(a.date ? { datePublished: a.date } : {}),
      })),
    }],
    crumbs: [{ name: "VibeWorthy", path: "/" }, { name: "文章", path: "/articles/" }],
  });
}

// ===== sitemap =====
function buildSitemap({ dates, chartLatest, weeks, articles }) {
  const url = (loc, { changefreq, priority, lastmod } = {}) =>
    `  <url>\n    <loc>${esc(loc)}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ""}${changefreq ? `    <changefreq>${changefreq}</changefreq>\n` : ""}${priority ? `    <priority>${priority}</priority>\n` : ""}  </url>`;
  const items = [
    url(`${SITE}/`, { changefreq: "daily", priority: "1.0", lastmod: dates.at(-1) }),
    url(`${SITE}/weekly/`, { changefreq: "weekly", priority: "0.8", lastmod: dates.at(-1) }),
    url(`${SITE}/articles/`, { changefreq: "weekly", priority: "0.8", lastmod: articles[0]?.date || dates.at(-1) }),
    ...articles.map((a) => url(`${SITE}${a.path}`, { changefreq: "monthly", priority: "0.7", lastmod: a.date || undefined })),
    url(`${SITE}/daily/`, { changefreq: "daily", priority: "0.8", lastmod: dates.at(-1) }),
    ...dates.map((d) => url(`${SITE}/daily/${d}/`, { changefreq: "monthly", priority: "0.6", lastmod: d })),
    ...[...weeks.entries()].map(([k, days]) => url(`${SITE}/weekly/${k}/`, { changefreq: "weekly", priority: "0.7", lastmod: days.at(-1) })),
    url(`${SITE}/chart/`, { changefreq: "weekly", priority: "0.7", lastmod: dates.at(-1) }),
    ...REGIONS.flatMap((r) => CHART_ORDER.map((c) =>
      url(`${SITE}/chart/${r.cc}/${c}/`, { changefreq: "daily", priority: "0.6", lastmod: chartLatest[r.cc] ?? dates.at(-1) }))),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join("\n")}\n</urlset>\n`;
}

// ===== 首页「今日文字版」快照 =====
async function renderHomeSnapshot({ dataRoot, latest, sources, verdicts }) {
  const g = await loadDayGroups(dataRoot, latest, sources);
  const c = countsOf(g);
  const titleOf = (name, list) => `<h3>${name}<span>${list.length}</span></h3>`;
  const col = (name, list, render, n = 8) => `<div class="seo-col">${titleOf(name, list)}${list.length
    ? `<ul>${list.slice(0, n).map(render).join("")}</ul>`
    : `<p class="seo-empty">今日无。</p>`}</div>`;

  const simpleApp = (a) => `<li><a href="${esc(appUrl(a))}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="seo-meta">${appMeta(a)}</span></li>`;

  return `${HOME_START}
<details class="seo-fold" id="text-version">
<summary>今日情报 · 文字版（<a href="/daily/${latest}/">${latest}</a>）· 搜索引擎与无脚本兜底</summary>
<p class="seo-snapshot-lead">8 个地区 App Store 榜单今日快照：<b>${c.n}</b> 款上架 30 天内的新 App 冲进榜单、
<b>${c.f}</b> 款 90 天内站稳畅销/付费榜、<b>${c.arb}</b> 条跨区搬运机会${c.mini ? `、微信小游戏畅销榜在榜 <b>${c.mini}</b> 款` : ""}。
以下是各档前几条，完整清单与理由见 <a href="/daily/${latest}/">${latest} 日报</a>。</p>
<div class="seo-cols">
${col("🆕 新 App 冲榜", g.brandNew, simpleApp)}
${col("🔥 赚钱信号", g.fresh, simpleApp)}
${col("🌍 搬运机会", g.opps, (r) => `<li><a href="https://apps.apple.com/${esc(r.source_region ?? "us")}/app/id${esc(r.id)}" target="_blank" rel="noopener">${esc(r.name)}</a><span class="seo-meta">可执行度 ${esc(r.score ?? "-")}/10 · ${esc(r.arbitrage_hint)}</span></li>`, 6)}
${col("🎮 小游戏", g.wxBoard, (x) => `<li><a href="${esc(x.url ?? "#")}" target="_blank" rel="noopener">${esc(x.name)}</a><span class="seo-meta">畅销榜 #${esc(x.rank)}${x.developer ? ` · ${esc(x.developer)}` : ""}</span></li>`, 6)}
</div>
<p class="seo-more"><a href="/daily/${latest}/">查看 ${latest} 完整日报 →</a> · <a href="/weekly/${isoWeek(latest)}/">本周精选</a> · <a href="/articles/">方法论文章</a> · <a href="/daily/">历史日报</a> · <a href="/chart/">8 区榜单存档</a></p>
</details>
${HOME_END}`;
}

// ===== 把快照写回 index.html（标记区间替换，标记缺失就跳过，绝不整文件重写）=====
async function injectHome(html) {
  const file = join(ROOT, "index.html");
  let src;
  try { src = await readFile(file, "utf8"); } catch { return { skipped: "index.html 不可读" }; }
  const n = src.split(HOME_START).length - 1;
  const m = src.split(HOME_END).length - 1;
  if (n !== 1 || m !== 1) return { skipped: `标记数量异常（START×${n} / END×${m}）` };
  const at = src.indexOf(HOME_START);
  if (src.indexOf(HOME_END) < at) return { skipped: "标记顺序颠倒" };
  const next = src.slice(0, at) + html + src.slice(src.indexOf(HOME_END) + HOME_END.length);
  if (next === src) return { changed: false };
  await writeFile(file, next);
  return { changed: true };
}

// ===== 编排 =====
async function listDates(dataRoot) {
  return (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name)).map((d) => d.name).sort();
}

export async function buildSeo({ dataRoot, today, dates, insights }) {
  const allDates = dates?.length ? [...dates].sort() : await listDates(dataRoot);
  if (!allDates.length) return { skipped: "无可用日期" };
  const index = await readJson(join(dataRoot, "index.json"));
  const sources = index?.sources ?? {};
  const verdicts = insights?.verdicts ?? (await readJson(join(dataRoot, "insights.json")))?.verdicts ?? null;

  const pagesRoot = join(dataRoot, "pages");
  const countsFile = join(pagesRoot, "daily-counts.json");
  const counts = (await readJson(countsFile)) ?? {};

  // 1) 每日归档页：今天必重生成（同日可能重跑）；历史日期缺失或生成器版本升级时补生成
  let daily = 0;
  for (const day of allDates) {
    const file = join(pagesRoot, "daily", day, "index.html");
    const need = day === today || counts[day]?.gen !== GEN || !(await exists(file));
    if (!need) continue;
    const i = allDates.indexOf(day);
    const page = await renderDailyPage({
      dataRoot, day, sources, verdicts,
      prevDay: allDates[i - 1] ?? null,
      nextDay: allDates[i + 1] ?? null,
    });
    await mkdir(join(pagesRoot, "daily", day), { recursive: true });
    await writeFile(file, page.html);
    counts[day] = { gen: GEN, ...page.counts, total: page.total };
    daily += 1;
  }
  await mkdir(pagesRoot, { recursive: true });
  await writeFile(countsFile, JSON.stringify(counts, null, 1));

  // 2) 日报总目录 + 榜单页 + 榜单总目录（整档重写，都是定数或 24 个固定 URL）
  await mkdir(join(pagesRoot, "daily"), { recursive: true });
  await writeFile(join(pagesRoot, "daily", "index.html"), renderArchivePage({ dates: allDates, counts }));

  const chartLatest = {};
  let chart = 0;
  for (const r of REGIONS) {
    const found = await latestChartFile(dataRoot, allDates, r.cc);
    if (found) chartLatest[r.cc] = found.day;
    for (const c of CHART_ORDER) {
      // 该区该榜没有数据时不生成空页（薄内容对 SEO 是负分，也会让用户点进空站）
      if (!(found?.data?.[c]?.length > 0)) continue;
      const page = await renderChartPage({ found, cc: r.cc, chart: c, verdicts, fallbackDay: allDates.at(-1) });
      await mkdir(join(pagesRoot, "chart", r.cc, c), { recursive: true });
      await writeFile(join(pagesRoot, "chart", r.cc, c, "index.html"), page);
      chart += 1;
    }
  }
  await mkdir(join(pagesRoot, "chart"), { recursive: true });
  await writeFile(join(pagesRoot, "chart", "index.html"), renderChartIndexPage());

  // 3) 周报页（按 ISO 周把日期分组）。本周仍在积累数据，所以「含今天的周」每次重生成；
  //    已过去的周内容冻结——只在页面缺失、生成器版本升级或窗口末日变化时重写，避免无谓 churn。
  const weeks = groupByWeek(allDates);
  const weekCountsFile = join(pagesRoot, "weekly-index.json");
  const weekCounts = (await readJson(weekCountsFile)) ?? {};
  let weekly = 0;
  for (const [key, days] of weeks) {
    const file = join(pagesRoot, "weekly", key, "index.html");
    const cur = weekCounts[key];
    const need = days.includes(today) || cur?.gen !== GEN || cur?.to !== days.at(-1) || !(await exists(file));
    if (!need) continue;
    const page = await renderWeeklyPage({ dataRoot, key, days, verdicts, current: days.includes(today) });
    await mkdir(join(pagesRoot, "weekly", key), { recursive: true });
    await writeFile(file, page.html);
    weekCounts[key] = { ...(weekCounts[key] ?? {}), gen: GEN, days: days.length, from: days[0], to: days.at(-1), ...page.counts };
    weekly += 1;
  }
  await mkdir(join(pagesRoot, "weekly"), { recursive: true });
  await writeFile(weekCountsFile, JSON.stringify(weekCounts, null, 1));
  await writeFile(join(pagesRoot, "weekly", "index.html"), renderWeeklyIndexPage({ weeks, counts: weekCounts }));

  // 4) 内容层：手写文章（整档重写；content/ 里的 .md 改了，下次运行即生效）
  const articles = await loadArticles(join(ROOT, "content"));
  await mkdir(join(pagesRoot, "articles"), { recursive: true });
  for (let i = 0; i < articles.length; i += 1) {
    const a = articles[i];
    await mkdir(join(pagesRoot, "articles", a.slug), { recursive: true });
    await writeFile(
      join(pagesRoot, "articles", a.slug, "index.html"),
      renderArticlePage({ a, prev: articles[i - 1] ?? null, next: articles[i + 1] ?? null }),
    );
  }
  await writeFile(join(pagesRoot, "articles", "index.html"), renderArticlesHubPage({ articles }));

  // 5) sitemap（放数据卷根：与 RSS 同级，nginx 直接 alias 到 /sitemap.xml）
  await writeFile(join(dataRoot, "sitemap.xml"), buildSitemap({ dates: allDates, chartLatest, weeks, articles }));

  // 6) 首页「今日文字版」快照（写回 index.html 的标记区间）
  const home = await injectHome(await renderHomeSnapshot({ dataRoot, latest: allDates.at(-1), sources, verdicts }));

  // 本次运行「内容有变化」的 URL：交给收录提交（IndexNow / 百度主动推送）
  const urls = [
    `${SITE}/`,
    `${SITE}/weekly/`,
    `${SITE}/articles/`,
    `${SITE}/daily/`,
    `${SITE}/chart/`,
    `${SITE}/daily/${today}/`,
    ...articles.map((a) => `${SITE}${a.path}`),
    ...[...weeks.keys()].map((k) => `${SITE}/weekly/${k}/`),
    ...Object.keys(chartLatest).flatMap((cc) => CHART_ORDER.map((c) => `${SITE}/chart/${cc}/${c}/`)),
  ];

  return {
    daily, chart, weekly,
    articles: articles.length,
    dates: allDates.length,
    home: home.skipped ? `跳过（${home.skipped}）` : home.changed ? "已更新" : "无变化",
    urls,
  };
}
