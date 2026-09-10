// 每日编排：榜单快照（B）→ 新上榜/新 App（A）→ 跨区搬运机会（C）→ Web 源（Show HN / TrustMRR / IH / PH）
// → 打赏渠道扫描（D）→ 小游戏信号（E：微信双榜 / 抖音热词 / 抖音月榜）→ 入库 Turso → 结论层 → 报告 + RSS + 每周精选
import { access, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runCharts } from "./run-charts.mjs";
import { runArbitrage } from "./run-arbitrage.mjs";
import { runShowHn } from "./lib/hn.mjs";
import { runTrustMrr } from "./lib/trustmrr.mjs";
import { runIndieHackers } from "./lib/indiehackers.mjs";
import { runProductHunt } from "./lib/producthunt.mjs";
import { buildFeeds } from "./lib/rss.mjs";
import { buildWeeklyDigest } from "./lib/newsletter.mjs";
import { runTips } from "./lib/tips.mjs";
import { runWxyx } from "./lib/wxyx.mjs";
import { runHotwords } from "./lib/hotwords.mjs";
import { runWxyxDouyin, syncDouyinMonthFile } from "./lib/wxyx-douyin.mjs";
import { syncDay } from "./lib/db-sync.mjs";
import { buildInsights, buildAppIndex } from "./lib/insights.mjs";
import { buildSeo } from "./lib/seo.mjs";
import { submitSearchEngines } from "./lib/submit.mjs";
import { REGIONS } from "./regions.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_ROOT = join(ROOT, "data");

function localDate() {
  // 目录名按北京时间：Actions runner 是 UTC，20:00 UTC 跑的其实是北京次日 04:00，
  // 按 UTC 取日期会让当日数据永远落在"昨天"的目录里
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
}

  // 表格单元转义竖线:TrustMRR 项目名常带 "|",会撑破 markdown 表
  const table = (apps, cols) =>
    apps.map((a) => `| ${cols.map((c) => String(c(a)).replace(/\|/g, "\\|")).join(" | ")} |`).join("\n");

// 管道 A/B 的 App 侧名单（报告与 RSS 共用）。
// 用跨区去重后的名单 + 隐藏 brand 档（沃尔玛问题：知名公司上榜没有参考价值）。
function pickBrandNewAndFresh(b) {
  const young = b.young_deduped ?? b.young_on_charts ?? [];
  const entrants = b.new_entrants ?? [];
  const youngIds = new Set(young.map((a) => `${a.region}:${a.id}`));
  const visible = (list) => list.filter((a) => a.tier !== "brand");
  return {
    brandNew: visible(young.filter((a) => a.brand_new)),
    fresh: visible([
      ...young.filter((a) => !a.brand_new),
      ...entrants.filter((a) => a.freshly_verified && !a.brand_new && !youngIds.has(`${a.region}:${a.id}`)),
    ]),
    hiddenBrands: young.filter((a) => a.tier === "brand").length,
  };
}

async function writeReport(today, b, c, w = {}, insights = null) {
  const { brandNew, fresh, hiddenBrands } = pickBrandNewAndFresh(b);
  const vmap = insights?.verdicts ?? {};
  const vLabel = insights?.verdict_label ?? { build: "建议做", watch: "继续观察", skip: "仅记录" };
  // 结论 chip:build→★,watch→△,skip/无→留空(不占注意力)
  const verdictCell = (key) => {
    const v = vmap[key];
    if (!v || v.v === "skip") return "-";
    return v.v === "build" ? `★ ${vLabel.build}` : `△ ${vLabel.watch}`;
  };
  const vTitle = (key) => vmap[key]?.why ?? "";

  const appCols = [
    (a) => `[${a.name}](${a.url ?? `https://apps.apple.com/${a.region}/app/id${a.id}`})`,
    (a) => a.category ?? "-",
    (a) => a.developer ?? "-",
    (a) => `${a.region.toUpperCase()} ${a.chart} #${a.rank}` + (a.region_count > 1 ? ` ·另${a.region_count - 1}区` : ""),
    (a) => String(a.age_days ?? "?"),
    (a) => a.is_indie == null ? "?" : a.is_indie ? "是" : "否",
    (a) => verdictCell(`app:${a.id}`),
  ];
  const headApp = "| App | 分类 | 开发者 | 榜位 | 上架天数 | indie? | 结论 |\n|---|---|---|---|---|---|---|";

  const lines = [
    `# VibeWorthy 每日情报 · ${today}`,
    "",
    `> 数据来源：Apple 官方榜单 RSS / Search API、Hacker News（Show HN）、TrustMRR API、Indie Hackers、Product Hunt、微信小游戏官方榜（应用宝）、抖音热榜。赚钱证据与可信度分档见 brief。`,
    `> 与 ${b.prev_dir ?? "（暂无更早快照）"} 比对。同一 App 多区在榜只算一款；知名公司产品（tier=brand）默认不列。`,
    "",
    `## 🆕 管道 A · 新 App 冲榜（在榜且上架 ≤30 天，${brandNew.length} 款${hiddenBrands ? `，已隐藏知名公司产品 ${hiddenBrands} 款` : ""}）`,
    "",
  ];
  lines.push(brandNew.length
    ? headApp + "\n" + table(brandNew, appCols)
    : "_今日无。_");
  lines.push(
    "",
    `## 🔥 管道 B · 被验证的赚钱信号（在榜且上架 31–90 天，${fresh.length} 款${hiddenBrands ? `，已隐藏知名公司产品 ${hiddenBrands} 款` : ""}）`,
    "",
  );
  lines.push(fresh.length
    ? headApp + "\n" + table(fresh, appCols)
    : "_今日无。_");
  lines.push(
    "",
    `## 🌍 管道 C · 机会清单（检查 ${c.checked} 款，进国 ${c.results.filter((r) => r.direction === "in").length} / 出海 ${c.results.filter((r) => r.direction === "out").length} / 跨区 ${c.results.filter((r) => r.direction === "cross" && r.arbitrage_hint).length}${c.excluded_regulatory ? `，已排除监管类候选 ${c.excluded_regulatory} 条` : ""}，按可执行度降序）`,
    "",
  );
  const opps = c.results.filter((r) => r.arbitrage_hint).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  if (opps.length) {
    lines.push("| 可执行度 | App | 分类 | 信号 | 证据 | 结论 |", "|---|---|---|---|---|---|");
    lines.push(table(opps, [
      (a) => String(a.score ?? "-"),
      (a) => `[${a.name}](https://apps.apple.com/${a.source_region}/app/id${a.id})`,
      (a) => a.category ?? "-",
      (a) => a.arbitrage_hint,
      (a) => a.regions[a.source_region]?.evidence ?? "-",
      (a) => verdictCell(`arb:${a.id}`),
    ]));
  } else {
    lines.push("_今日无跨区空缺命中。_");
  }

  // Web 半边：Show HN（管道 A）与 TrustMRR（管道 B）
  const hn = w.showhn?.items ?? [];
  lines.push(
    "",
    `## 👀 Show HN · 最近 24h（${hn.length} 条，按热度）`,
    "",
  );
  if (hn.length) {
    lines.push("| 项目 | 一句话 | 分/评 | 链接 |", "|---|---|---|---|");
    lines.push(table(hn.slice(0, 15), [
      (h) => h.name ?? "-",
      (h) => `[HN](${h.hn_url})`,
      (h) => `${h.points} / ${h.comments}`,
      (h) => (h.url !== h.hn_url ? `[产品](${h.url})` : "—"),
    ]));
  } else {
    lines.push("_今日无（或源失败，见运行日志）。_");
  }

  const t = w.trustmrr;
  lines.push("");
  if (t) {
    lines.push(`## 💰 TrustMRR · 验证收入的 Web 产品（新面孔 ${t.new_faces.length} / 收入变动 ${t.revenue_movers.length}）`, "");
    lines.push(`> 收入经 Stripe/RevenueCat 等支付渠道验证（revenue_verified=true）。摘要式引用，条目链回 TrustMRR。与 ${t.compared_against ?? "（首日无更早快照）"} 比对。`, "");
    if (t.new_faces.length) {
      lines.push("**新进入摘要**：", "", "| 项目 | 近30天收入 | 出售中 | 分类 | 结论 |", "|---|---|---|---|---|---|");
      lines.push(table(t.new_faces.slice(0, 10), [
        (s) => `[${s.name}](${s.url})`,
        (s) => (s.revenue_last30d != null ? `$${Math.round(s.revenue_last30d).toLocaleString()}` : "-"),
        (s) => (s.on_sale ? "是" : "否"),
        (s) => s.category ?? "-",
        (s) => verdictCell(`web:trustmrr:${s.slug}`),
      ]));
    }
    if (t.revenue_movers.length) {
      lines.push("", "**收入显著变动（|Δ|≥20%）**：", "", "| 项目 | 变动 | 近30天收入 |", "|---|---|---|");
      lines.push(table(t.revenue_movers.slice(0, 10), [
        (s) => `[${s.name}](${s.url})`,
        (s) => `${s.revenue_delta > 0 ? "+" : ""}${Math.round(s.revenue_delta * 100)}%`,
        (s) => `$${Math.round(s.revenue_last30d).toLocaleString()}`,
      ]));
    }
    if (!t.new_faces.length && !t.revenue_movers.length) lines.push("_今日无新增信号。_");
  } else {
    lines.push("## 💰 TrustMRR", "", "_本日未运行（缺 TRUSTMRR_API_KEY 或源失败）。_");
  }

  // 管道 E · 小游戏：微信双榜（应用宝官方）+ 抖音热词 + 抖音月榜
  const wx = w.wxyx;
  if (wx) {
    lines.push(
      "",
      `## 🎮 微信小游戏排行（应用宝官方快照，新进榜 ${wx.new_in_bestsell} / 跃升≥5名 ${wx.risers} / 新游新面孔 ${wx.new_games_faces.length}）`,
      "",
      "> 畅销榜=收入排名代理（官方只出名次不出流水，估算档）。与上一快照比对排名变动。",
      "",
    );
    const deltaCell = (g) =>
      g.is_new ? "🆕 新进榜" : (g.rank_delta ?? 0) > 0 ? `↑${g.rank_delta}` : (g.rank_delta ?? 0) < 0 ? `↓${-g.rank_delta}` : "—";
    lines.push("| 排名 | 游戏 | 开发商 | 变动 |", "|---|---|---|---|");
    lines.push(table(wx.bestsell.slice(0, 20), [
      (g) => `#${g.rank}`,
      (g) => `[${g.name}](${g.url})`,
      (g) => g.developer ?? "-",
      deltaCell,
    ]));
    if (wx.new_games_faces?.length) {
      lines.push("", `**新游榜新面孔（${wx.new_games_faces.length} 款，对比 ${wx.compared_against ?? "首日"}）**：`,
        wx.new_games_faces.slice(0, 10).map((g) => `- [${g.name}](${g.url})${g.developer ? ` · ${g.developer}` : ""}`).join("\n"));
    }
  } else {
    lines.push("", "## 🎮 微信小游戏排行", "", "_本日未运行或源失败。_");
  }
  const hw = w.hotwords;
  if (hw) {
    lines.push("", `## 🔍 抖音热词（官方热榜 Top${hw.count}，游戏相关 ${hw.game_related} 条）`, "");
    if (hw.game_words?.length) {
      lines.push(`游戏/小游戏相关词：${hw.game_words.join("、")}（完整热词见 data/${today}/hotwords.json）`);
    } else {
      lines.push("_今日无游戏相关词上榜（完整热词见 data 文件，选题风向参考）。_");
    }
  }
  const dy = w.douyin;
  if (dy && !dy.skipped) {
    lines.push(
      "",
      `## 📱 抖音小游戏月榜（${dy.month}，ADX 口径摘要）`,
      "",
      `> 抖音无官方公开收入榜；ADX（DataEye）月度 Top100 经 GameLook 发布，此处摘要引用 Top10。[原文](${dy.article_url})`,
      "",
      `Top10：${dy.top10.map((n, i) => `${i + 1}.${n}`).join(" ")}`,
    );
  }

  // Web 动态：Indie Hackers（自报）+ Product Hunt（社区 launch）。与验证档严格区分。
  const ih = w.indiehackers;
  const ph = w.producthunt;
  if (ih || ph) {
    lines.push(
      "",
      "## 🌐 Web 动态 · 自报与社区信号（非验证）",
      "",
      "> 出海线补充：Indie Hackers 收入为开发者自报（revenue_verified=false），仅作线索，勿与上方支付验证档混淆。Product Hunt 为社区自荐 launch。",
      "",
    );
    if (ih) {
      lines.push(`**Indie Hackers 新面孔（自报收入，${ih.new_faces.length} 条，对比 ${ih.compared_against ?? "首日"}）**：`, "");
      if (ih.new_faces.length) {
        lines.push("| 产品 | 一句话 | 自报月收入 |", "|---|---|---|");
        lines.push(table(ih.new_faces.slice(0, 10), [
          (s) => `[${s.name}](${s.url})`,
          (s) => s.tagline ?? "-",
          (s) => (s.revenue_monthly != null ? `$${s.revenue_monthly.toLocaleString()}/mo` : "-"),
        ]));
      } else {
        lines.push("_今日无新面孔。_");
      }
    }
    if (ph) {
      lines.push("", `**Product Hunt 最近 ${ph.window_hours ?? 24}h（${ph.items.length} 条）**：`, "");
      if (ph.items.length) {
        lines.push("| 产品 | 一句话 |", "|---|---|");
        lines.push(table(ph.items.slice(0, 15), [
          (p) => `[${p.name}](${p.url})`,
          (p) => p.tagline ?? "-",
        ]));
      } else {
        lines.push("_窗口内无新 launch。_");
      }
    }
  }
  // ☕ 管道 D · 打赏信号
  const tipsFound = w.tips?.found ?? [];
  lines.push(
    "",
    `## ☕ 打赏渠道扫描（候选 ${w.tips?.candidates ?? 0} 站，实抓 ${w.tips?.checked ?? 0}，命中 ${tipsFound.length}）`,
    "",
    "> 只扫公开渠道：Buy Me a Coffee / Ko-fi / GitHub Sponsors。不付费也能用仍有人掏钱 = 强需求信号。域名 14 天内不重抓。",
    "",
  );
  if (tipsFound.length) {
    for (const f of tipsFound) {
      lines.push(`- [${f.domain}](${f.url})（来自 ${f.source}）· ${f.found.map((ch) => `[${ch.platform}](${ch.url})`).join(" / ")}`);
    }
  } else {
    lines.push("_今日无命中（或缓存期内未重抓）。_");
  }

  lines.push(
    "",
    "---",
    "_未上架 ≠ 没人搬运过（可能下架/改名），候选需人工复核。监管类（赌博/直播/导航等需牌照类目）已自动排除——它们的“未上架国区”是牌照问题不是机会。进国候选附国区“疑似同类”（App Store 国区关键词检索的启发式结果，需人工确认是否真克隆）。_",
    "",
  );
  await writeFile(join(DATA_ROOT, today, "report.md"), lines.join("\n"));
}

export async function main() {
  const today = process.argv[2] ?? localDate();
  const dataDir = join(DATA_ROOT, today);
  await mkdir(dataDir, { recursive: true });

  console.log(`[${today}] 管道 B：榜单快照 + 年轻 App 扫描 + 新上榜比对…`);
  const b = await runCharts(DATA_ROOT, today);
  console.log(`  在榜年轻 App：≤30天 ${b.young_new} / 31-90天 ${b.young_count - b.young_new}；新面孔（对比 ${b.prev_dir ?? "无"}）${b.entrant_count}`);

  console.log(`[${today}] 管道 C：跨区搬运矩阵…`);
  const c = await runArbitrage(DATA_ROOT, today);
  console.log(`  检查 ${c.checked} 款，命中 ${c.opportunities} 条搬运机会`);

  // Web 源：单源失败不影响整体（降级策略），失败时报告里标注
  let w = {};
  console.log(`[${today}] Web 源：Show HN…`);
  try {
    w.showhn = await runShowHn(DATA_ROOT, today);
    console.log(`  最近 24h Show HN 有效条目 ${w.showhn.items.length}（扫描 ${w.showhn.scanned}）`);
  } catch (err) {
    console.error(`  Show HN 失败（跳过）：${err.message}`);
  }
  console.log(`[${today}] Web 源：TrustMRR…`);
  try {
    w.trustmrr = await runTrustMrr(DATA_ROOT, today);
    console.log(`  新面孔 ${w.trustmrr.new_faces.length} / 收入变动 ${w.trustmrr.revenue_movers.length}（摘要 ${w.trustmrr.digest_count} 条，对比 ${w.trustmrr.compared_against ?? "无"}）`);
  } catch (err) {
    console.error(`  TrustMRR 失败（跳过）：${err.message}`);
  }
  console.log(`[${today}] Web 源：Indie Hackers…`);
  try {
    w.indiehackers = await runIndieHackers(DATA_ROOT, today);
    console.log(`  最新列表 ${w.indiehackers.latest_count} 条，新面孔 ${w.indiehackers.new_faces.length}（对比 ${w.indiehackers.compared_against ?? "无"}）`);
  } catch (err) {
    console.error(`  Indie Hackers 失败（跳过）：${err.message}`);
  }
  console.log(`[${today}] Web 源：Product Hunt…`);
  try {
    w.producthunt = await runProductHunt(DATA_ROOT, today);
    console.log(`  最近 24h launch ${w.producthunt.items.length} 条（feed 共 ${w.producthunt.scanned}）`);
  } catch (err) {
    console.error(`  Product Hunt 失败（跳过）：${err.message}`);
  }

  // 管道 D · 打赏信号:扫当日 Web 条目的产品站,检测公开打赏渠道(域名级缓存,14 天内不重抓)
  console.log(`[${today}] Web 源：打赏渠道扫描…`);
  try {
    w.tips = await runTips(DATA_ROOT, today);
    console.log(`  候选 ${w.tips.candidates} 站，实抓 ${w.tips.checked}，命中打赏渠道 ${w.tips.found}（缓存外，每日上限 20）`);
  } catch (err) {
    console.error(`  打赏扫描失败（跳过）：${err.message}`);
  }

  // 管道 E · 小游戏信号:微信双榜(应用宝官方) + 抖音热词(官方公开接口) + 抖音小游戏月榜(ADX/GameLook)
  console.log(`[${today}] Web 源：微信小游戏双榜（应用宝官方）…`);
  try {
    w.wxyx = await runWxyx(DATA_ROOT, today);
    console.log(`  畅销榜 ${w.wxyx.bestsell_count} / 新游榜 ${w.wxyx.new_games_count}；新进榜 ${w.wxyx.new_in_bestsell} / 跃升≥5 ${w.wxyx.risers}（最高+${w.wxyx.max_rise}）/ 新游新面孔 ${w.wxyx.new_games_faces.length}`);
  } catch (err) {
    console.error(`  微信小游戏榜失败（跳过）：${err.message}`);
  }
  console.log(`[${today}] Web 源：抖音热词…`);
  try {
    w.hotwords = await runHotwords(DATA_ROOT, today);
    console.log(`  热词 ${w.hotwords.count} 条，游戏相关 ${w.hotwords.game_related} 条${w.hotwords.game_words.length ? `（如：${w.hotwords.game_words.join("、")}）` : ""}`);
  } catch (err) {
    console.error(`  抖音热词失败（跳过）：${err.message}`);
  }
  console.log(`[${today}] Web 源：抖音小游戏月榜（ADX/GameLook，月更）…`);
  try {
    w.douyin = await runWxyxDouyin(DATA_ROOT, today);
    if (w.douyin.skipped) console.log(`  跳过：${w.douyin.reason}`);
    else console.log(`  ${w.douyin.month} Top10：${w.douyin.top10.slice(0, 3).join("、")}…`);
  } catch (err) {
    console.error(`  抖音月榜失败（跳过）：${err.message}`);
  }
  // 月更快照镜像到 data 根目录（前端读根目录，避免按日目录取文件 404）
  try {
    const month = await syncDouyinMonthFile(DATA_ROOT);
    if (month) console.log(`  月榜镜像 → data/douyin-month.json（${month}）`);
  } catch (err) {
    console.error(`  月榜镜像失败（跳过）：${err.message}`);
  }

  // 入库 + 结论层:写多读少(全 upsert),聚合只在库上读一次;失败不影响报告输出
  let insights = null;
  console.log(`[${today}] 历史入库 → Turso…`);
  try {
    const sync = await syncDay(DATA_ROOT, today);
    if (sync.skipped) console.log(`  跳过：${sync.reason}`);
    else console.log(`  chart ${sync.chart_entries} / app_signals ${sync.app_signals} / web ${sync.web_signals} / arbitrage ${sync.arbitrage}`);
  } catch (err) {
    console.error(`  入库失败（不影响后续步骤）：${err.message}`);
  }
  console.log(`[${today}] 结论层：历史聚合 + Build/Watch/Skip…`);
  try {
    insights = await buildInsights(DATA_ROOT, today);
    // 本地 App 名字索引(供 MCP 零 DB 读做名字解析)
    await buildAppIndex(DATA_ROOT);
    console.log(`  ${insights.source === "turso" ? "库上聚合" : "本地文件聚合（DB 不可用）"}：建议做 ${insights.build} / 观察 ${insights.watch}（apps ${insights.apps} / web ${insights.web} / 机会 ${insights.arbitrage}）→ data/insights.json`);
  } catch (err) {
    console.error(`  结论层失败（报告继续，无结论列）：${err.message}`);
  }

  await writeReport(today, b, c, w, insights);

  // RSS 输出到 data/（随数据卷持久化，站点从 /data/*.xml 提供）
  const { brandNew, fresh } = pickBrandNewAndFresh(b);
  const opps = c.results.filter((r) => r.arbitrage_hint).sort((a, b2) => (b2.score ?? 0) - (a.score ?? 0));
  const feeds = buildFeeds({
    today,
    charts: { brand_new: brandNew, fresh },
    trustmrr: w.trustmrr,
    showhn: w.showhn,
    indiehackers: w.indiehackers,
    producthunt: w.producthunt,
    arbitrage: { opportunities: opps },
    wxyx: w.wxyx,
    hotwords: w.hotwords,
    douyin: w.douyin,
  });
  for (const [file, xml] of Object.entries(feeds)) {
    await writeFile(join(DATA_ROOT, file), xml);
  }

  // 每周精选草稿（价值单位原型）：跨日聚合，人工精选后发邮件
  const wk = await buildWeeklyDigest(DATA_ROOT, today);
  if (wk.days) console.log(`  每周精选草稿 → data/weekly-digest.md（聚合 ${wk.days} 天：冲榜 ${wk.fresh} / 赚钱 ${wk.money} / 机会 ${wk.arbitrage}）`);

  // 更新日期与区域清单（前端从这里发现可用数据与区域列表）
  const dates = (await readdir(DATA_ROOT, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort();
  // 可选源的首现日期：前端据此判断"该日期是否有这个文件"，
  // 避免对不存在的文件发请求（浏览器控制台 404 噪音）
  const OPTIONAL_FILES = [
    "arbitrage.json", "show-hn.json", "trustmrr.json", "indiehackers.json",
    "producthunt.json", "wxyx.json", "hotwords.json", "wxyx-douyin.json",
  ];
  const sources = {};
  for (const f of OPTIONAL_FILES) {
    for (const d of dates) {
      try { await access(join(DATA_ROOT, d, f)); sources[f.replace(/\.json$/, "")] = d; break; } catch { /* 该日无此文件 */ }
    }
  }
  await writeFile(join(DATA_ROOT, "index.json"), JSON.stringify({ dates, regions: REGIONS, sources }, null, 1));

  // SEO 静态页：把当日数据翻译成搜索引擎可抓取的 HTML（每日归档页 / 榜单页 / sitemap / 首页文字版）。
  // 页面写在数据卷 data/pages/ 下，由 nginx 以 /daily/、/chart/ 的干净 URL 暴露（见 docker/nginx.conf）
  console.log(`[${today}] SEO 静态页…`);
  try {
    const seo = await buildSeo({ dataRoot: DATA_ROOT, today, dates, insights });
    console.log(`  日报 ${seo.daily} 页 / 榜单 ${seo.chart} 页 / 周报 ${seo.weekly} 页 / 文章 ${seo.articles} 篇（归档共 ${seo.dates} 天）/ sitemap 已重生成 / 首页文字版：${seo.home}`);
    // 收录提交：把本次变化的 URL 推给搜索引擎（IndexNow 即时收录 + 百度主动推送）。
    // 只在 CI 或显式 SEO_SUBMIT=1 时真正发起——本地跑管道不该去骚扰搜索引擎。
    try {
      const sub = await submitSearchEngines(DATA_ROOT, seo.urls ?? []);
      console.log(`  收录提交：${sub.skipped ?? `${sub.count} 个 URL（IndexNow ${sub.indexnow} / 百度 ${sub.baidu}）`}`);
    } catch (err) {
      console.error(`  收录提交失败（不影响其他产出）：${err.message}`);
    }
  } catch (err) {
    console.error(`  SEO 静态页失败（不影响数据产出）：${err.message}`);
  }

  console.log(`[${today}] 完成 → data/${today}/report.md（已归档 ${dates.length} 天）`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
