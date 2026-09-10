// 每周精选草稿（价值单位原型）：不是日流的转贴，而是“本周反复出现的信号 + 可执行机会 + 证据链”。
// 用户要买的是筛选后的少数线索，不是原始数据——管道只负责跨日聚合、去重与初排
// （在榜天数是日流给不出的复利信号），发送前必须人工精选：哪几条值得占用读者
// 的注意力，是产品判断本身，不该交给规则。
// 产出 data/weekly-digest.md，人工精选后粘贴到任意邮件工具发送（发送渠道另接）。
//
// 跨日聚合 collectWeekly() 同时被 SEO 周报页（pipeline/lib/seo.mjs → /weekly/）复用，
// 保证“邮件草稿”与“公开周报页”口径一致——两处各写一套聚合迟早会打架。
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const readJson = async (p) => {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
};

const table = (rows, cols) => rows.map((r) => `| ${cols.map((c) => String(c(r)).replace(/\|/g, "\\|")).join(" | ")} |`).join("\n");

// 在榜天数降序 → 上架越新越靠前（持续性优先，同龄的看谁更新）
export const rankDays = (m) =>
  [...m.values()].sort((x, y) => y.days - x.days || (x.app.age_days ?? 999) - (y.app.age_days ?? 999));

// —— 跨日聚合：把一周的每日快照压成「在榜天数 + 最好榜位 + 去重后的信号」——
// 返回的 Map 里，`days` = 本周在榜天数（连续出现比单日上榜信号强得多）。
export async function collectWeekly(dataRoot, week) {
  const fresh = new Map(); // 新 App 冲榜（当日 ≤30 天）
  const money = new Map(); // 赚钱信号（31–90 天）
  for (const day of week) {
    const ne = await readJson(join(dataRoot, day, "new-entrants.json"));
    for (const a of ne?.young_deduped ?? []) {
      if (a.tier === "brand") continue;
      const bucket = a.brand_new ? fresh : money;
      // 以最新一天的快照为准：与日更报告口径一致，且最新年龄最准
      // （预售 App 会提前上榜，早期快照的 age_days 被钳为 0，取首日会显示假 0 天）
      const cur = bucket.get(a.id) ?? { app: a, days: 0, best_rank: a.rank ?? 999 };
      cur.days += 1;
      cur.best_rank = Math.min(cur.best_rank, a.rank ?? 999);
      cur.app = a;
      bucket.set(a.id, cur);
    }
  }

  // —— 搬运机会：整周保留每个 App 的最高分版本（含国区疑似同类）
  const arb = new Map();
  for (const day of week) {
    const aj = await readJson(join(dataRoot, day, "arbitrage.json"));
    for (const r of aj?.candidates ?? []) {
      if (!r.arbitrage_hint) continue;
      const cur = arb.get(r.id);
      if (!cur || (r.score ?? 0) > (cur.score ?? 0)) arb.set(r.id, r);
    }
  }

  // —— Web 侧：跨日去重，首次出现日即入选日
  const tmNew = new Map(), tmMove = new Map(), ih = new Map(), ph = new Map(), hn = new Map();
  for (const day of week) {
    const t = await readJson(join(dataRoot, day, "trustmrr.json"));
    for (const s of t?.signals?.new_faces ?? []) if (!tmNew.has(s.slug)) tmNew.set(s.slug, { item: s });
    for (const s of t?.signals?.revenue_movers ?? []) if (!tmMove.has(s.slug)) tmMove.set(s.slug, { item: s });
    const ihj = await readJson(join(dataRoot, day, "indiehackers.json"));
    for (const s of ihj?.signals?.new_faces ?? []) if (!ih.has(s.slug)) ih.set(s.slug, { item: s });
    const pj = await readJson(join(dataRoot, day, "producthunt.json"));
    for (const p of pj?.items ?? []) if (!ph.has(p.id)) ph.set(p.id, { item: p });
    const hj = await readJson(join(dataRoot, day, "show-hn.json"));
    for (const h of hj?.items ?? []) {
      const cur = hn.get(h.id);
      if (!cur || (h.points ?? 0) > (cur.item.points ?? 0)) hn.set(h.id, { item: h });
    }
  }

  // —— 小游戏（管道 E）：微信畅销榜按 pkg 跨日聚合（在榜天数 = 榜单复利信号）
  const wxGames = new Map(); // pkg → { game, days, best_rank, latest_delta, new_confirmed }
  for (const day of week) {
    const wj = await readJson(join(dataRoot, day, "wxyx.json"));
    for (const g of wj?.bestsell ?? []) {
      const cur = wxGames.get(g.pkg_name) ?? { game: g, days: 0, best_rank: g.rank ?? 999, latest_delta: null, new_confirmed: false };
      cur.days += 1;
      cur.best_rank = Math.min(cur.best_rank, g.rank ?? 999);
      // 只信"有比对基线那天"的 is_new：管道首日无历史快照时全体 is_new=true，是假新进榜
      if (g.is_new && wj.compared_against) cur.new_confirmed = true;
      cur.latest_delta = g.is_new ? null : (g.rank_delta ?? cur.latest_delta);
      if (day >= (cur.last_day ?? "")) { cur.last_day = day; cur.game = g; }
      wxGames.set(g.pkg_name, cur);
    }
  }
  // 抖音月榜（月更）：窗口内取最新一份
  let dyw = null;
  for (const day of [...week].reverse()) {
    dyw = await readJson(join(dataRoot, day, "wxyx-douyin.json"));
    if (dyw) break;
  }

  // ☕ 打赏信号：不付费也能用、仍有人自愿掏钱——强需求信号（跨日去重）
  const tips = new Map();
  for (const day of week) {
    const tj = await readJson(join(dataRoot, day, "tips.json"));
    for (const f of tj?.found ?? []) if (!tips.has(f.domain)) tips.set(f.domain, { item: f, day });
  }

  return { fresh, money, arb, tmNew, tmMove, ih, ph, hn, wxGames, dyw, tips };
}

export async function buildWeeklyDigest(dataRoot, today, { windowDays = 7 } = {}) {
  const dirs = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name) && d.name <= today)
    .map((d) => d.name)
    .sort();
  const week = dirs.slice(-windowDays);
  if (!week.length) return { days: 0 };

  const { fresh, money, arb, tmNew, tmMove, ih, ph, hn, wxGames, dyw, tips } = await collectWeekly(dataRoot, week);

  // 结论层(build/watch + 一句话理由)来自 insights.json(库上聚合的静态快照)
  const ins = await readJson(join(dataRoot, "insights.json"));
  const vmap = (ins && ins.as_of >= week[0] ? ins.verdicts : null) ?? {};
  const vLabel = ins?.verdict_label ?? { build: "建议做", watch: "继续观察" };
  const verdictCell = (key) => {
    const v = vmap[key];
    if (!v || v.v === "skip") return "-";
    return v.v === "build" ? `★ ${vLabel.build}` : `△ ${vLabel.watch}`;
  };

  // —— 渲染
  const appCols = [
    (x) => `[${x.app.name}](${x.app.url ?? `https://apps.apple.com/${x.app.region}/app/id${x.app.id}`})`,
    (x) => x.app.category ?? "-",
    (x) => `${(x.app.region ?? "").toUpperCase()} ${x.app.chart ?? ""} #${x.best_rank}`,
    (x) => `${x.days} 天`,
    (x) => String(x.app.age_days ?? "?"),
    (x) => (x.app.is_indie == null ? "?" : x.app.is_indie ? "是" : "否"),
    (x) => verdictCell(`app:${x.app.id}`),
  ];
  const headApp = "| App | 分类 | 最好榜位 | 本周在榜 | 上架天数 | indie? | 结论 |\n|---|---|---|---|---|---|---|";

  const lines = [
    `# VibeWorthy 每周精选 · ${week[0]} ~ ${week.at(-1)}`,
    "",
    `> 草稿：管道从 ${week.length} 天快照自动聚合（跨日去重、按信号强度初排）。**发送前请人工精选**——`,
    `> 每周只留 3–5 条自己会想动手的，其余删掉；这份草稿的价值在于“本周反复在榜”和“疑似同类”两个日流给不出的维度。`,
    "",
  ];

  const freshRows = rankDays(fresh).slice(0, 10);
  lines.push(`## 🆕 新 App 冲榜（${fresh.size} 款去重后）`, "");
  lines.push(freshRows.length ? headApp + "\n" + table(freshRows, appCols) : "_本周无。_");

  const moneyRows = rankDays(money).slice(0, 10);
  lines.push("", `## 🔥 赚钱信号（${money.size} 款去重后）`, "");
  lines.push(moneyRows.length ? headApp + "\n" + table(moneyRows, appCols) : "_本周无。_");

  const arbRows = [...arb.values()].sort((x, y) => (y.score ?? 0) - (x.score ?? 0)).slice(0, 8);
  lines.push("", `## 🌍 搬运机会（${arb.size} 条去重后，按可执行度）`, "");
  if (arbRows.length) {
    lines.push(
      "| 可执行度 | App | 信号（含国区疑似同类） | 结论 |",
      "|---|---|---|---|",
      table(arbRows, [
        (r) => String(r.score ?? "-"),
        (r) => `[${r.name}](https://apps.apple.com/${r.source_region}/app/id${r.id})`,
        (r) => r.arbitrage_hint,
        (r) => verdictCell(`arb:${r.id}`),
      ]),
    );
  } else {
    lines.push("_本周无命中。_");
  }

  const tmNewRows = [...tmNew.values()].sort((x, y) => (y.item.revenue_last30d ?? -1) - (x.item.revenue_last30d ?? -1)).slice(0, 5);
  if (tmNewRows.length || tmMove.size) {
    lines.push("", "## 💰 验证收入（TrustMRR）", "");
    for (const { item: s } of tmNewRows) {
      lines.push(`- [${s.name}](${s.url})${s.revenue_last30d != null ? ` · 近 30 天 $${Math.round(s.revenue_last30d).toLocaleString()}` : ""}${s.on_sale ? " · 出售中" : ""}`);
    }
    for (const { item: s } of tmMove.values()) {
      lines.push(`- [${s.name}](${s.url}) · 收入 ${s.revenue_delta > 0 ? "+" : ""}${Math.round(s.revenue_delta * 100)}%（$${Math.round(s.prev_revenue_last30d).toLocaleString()} → $${Math.round(s.revenue_last30d).toLocaleString()}）`);
    }
  }

  const wxRows = [...wxGames.values()]
    .sort((x, y) => y.days - x.days || (x.best_rank ?? 999) - (y.best_rank ?? 999))
    .slice(0, 8);
  if (wxRows.length) {
    lines.push("", `## 🎮 小游戏排行（微信畅销榜，${week.length} 天去重后）`, "");
    lines.push("| 游戏 | 开发商 | 当前榜位 | 本周在榜 | 本周变动 |", "|---|---|---|---|---|");
    lines.push(table(wxRows, [
      (r) => `[${r.game.name}](${r.game.url ?? "https://sj.qq.com/wechat-game/best-sell-game-rank"})`,
      (r) => r.game.developer ?? "-",
      (r) => `#${r.game.rank}`,
      (r) => `${r.days} 天`,
      (r) => r.new_confirmed ? "🆕 本周新进榜" : r.latest_delta == null ? "—" : r.latest_delta > 0 ? `↑${r.latest_delta}` : r.latest_delta < 0 ? `↓${-r.latest_delta}` : "持平",
    ]));
    if (dyw) {
      lines.push("", `> 📱 抖音小游戏月榜（${dyw.month}，ADX 口径）：${(dyw.top10 ?? []).slice(0, 5).join("、")}… · [来源](${dyw.article_url})`);
    }
  }

  if (tips.size) {
    lines.push("", "## ☕ 打赏信号（公开打赏渠道，自愿付费）", "");
    for (const { item: f, day } of tips.values()) {
      const chans = f.found.map((c) => `[${c.platform}](${c.url})`).join(" / ");
      lines.push(`- [${f.domain}](${f.url}) · ${chans} · 首见 ${day}`);
    }
  }

  const ihRows = [...ih.values()].map((x) => x.item).filter((s) => (s.revenue_monthly ?? 0) >= 100).slice(0, 5);
  const hnRows = [...hn.values()].map((x) => x.item).sort((x, y) => (y.points ?? 0) - (x.points ?? 0)).slice(0, 5);
  const phRows = [...ph.values()].map((x) => x.item).slice(0, 5);
  if (ihRows.length || hnRows.length || phRows.length) {
    lines.push("", "## 🌐 Web 动态（自报 / 社区，非验证）", "");
    for (const s of ihRows) lines.push(`- [${s.name}](${s.url})（IH 自报）${s.revenue_monthly != null ? ` $${s.revenue_monthly.toLocaleString()}/mo` : ""}${s.tagline ? ` · ${s.tagline}` : ""}`);
    for (const h of hnRows) lines.push(`- [${h.name}](${h.url ?? h.hn_url})（Show HN ${h.points} 分）`);
    for (const p of phRows) lines.push(`- [${p.name}](${p.url})（Product Hunt）${p.tagline ?? ""}`);
  }

  await writeFile(join(dataRoot, "weekly-digest.md"), lines.join("\n"));
  return {
    days: week.length,
    fresh: fresh.size,
    money: money.size,
    arbitrage: arb.size,
  };
}
