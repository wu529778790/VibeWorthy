// 每日编排：榜单快照（B）→ 新上榜/新 App（A）→ 跨区搬运机会（C）→ 当日报告
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runCharts } from "./run-charts.mjs";
import { runArbitrage } from "./run-arbitrage.mjs";
import { REGIONS } from "./regions.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_ROOT = join(ROOT, "data");

function localDate() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const table = (apps, cols) =>
  apps.map((a) => `| ${cols.map((c) => c(a)).join(" | ")} |`).join("\n");

async function writeReport(today, b, c) {
  const entrants = b.new_entrants ?? [];
  const young = b.young_on_charts ?? [];
  const youngIds = new Set(young.map((a) => `${a.region}:${a.id}`));
  const brandNew = young.filter((a) => a.brand_new);
  const fresh = [
    ...young.filter((a) => !a.brand_new),
    ...entrants.filter((a) => a.freshly_verified && !a.brand_new && !youngIds.has(`${a.region}:${a.id}`)),
  ];

  const appCols = [
    (a) => `[${a.name}](${a.url ?? `https://apps.apple.com/${a.region}/app/id${a.id}`})`,
    (a) => a.category ?? "-",
    (a) => a.developer ?? "-",
    (a) => `${a.region.toUpperCase()} ${a.chart} #${a.rank}`,
    (a) => String(a.age_days ?? "?"),
    (a) => a.is_indie == null ? "?" : a.is_indie ? "是" : "否",
  ];
  const headApp = "| App | 分类 | 开发者 | 榜位 | 上架天数 | indie? |\n|---|---|---|---|---|---|";

  const lines = [
    `# VibeWorthy 每日情报 · ${today}`,
    "",
    `> 数据来源：Apple 官方榜单 RSS / Search API。赚钱证据 = 榜单上榜；可信度分档见 brief。`,
    `> 与 ${b.prev_dir ?? "（暂无更早快照）"} 比对。`,
    "",
    `## 🆕 管道 A · 新 App 冲榜（在榜且上架 ≤30 天，${brandNew.length} 款）`,
    "",
  ];
  lines.push(brandNew.length
    ? headApp + "\n" + table(brandNew, appCols)
    : "_今日无。_");
  lines.push(
    "",
    `## 🔥 管道 B · 被验证的赚钱信号（在榜且上架 31–90 天，${fresh.length} 款）`,
    "",
  );
  lines.push(fresh.length
    ? headApp + "\n" + table(fresh, appCols)
    : "_今日无。_");
  lines.push(
    "",
    `## 🌍 管道 C · 机会清单（检查 ${c.checked} 款，进国 ${c.results.filter((r) => r.direction === "in").length} / 出海 ${c.results.filter((r) => r.direction === "out").length} / 跨区 ${c.results.filter((r) => r.direction === "cross" && r.arbitrage_hint).length}，按可执行度降序）`,
    "",
  );
  const opps = c.results.filter((r) => r.arbitrage_hint).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  if (opps.length) {
    lines.push("| 可执行度 | App | 分类 | 信号 | 证据 |", "|---|---|---|---|---|");
    lines.push(table(opps, [
      (a) => String(a.score ?? "-"),
      (a) => `[${a.name}](https://apps.apple.com/${a.source_region}/app/id${a.id})`,
      (a) => a.category ?? "-",
      (a) => a.arbitrage_hint,
      (a) => a.regions[a.source_region]?.evidence ?? "-",
    ]));
  } else {
    lines.push("_今日无跨区空缺命中。_");
  }
  lines.push(
    "",
    "---",
    "_未上架 ≠ 没人搬运过（可能下架/改名），候选需人工复核。管道 C 的“进国候选”多数来自大厂在榜 App，重点看其中 indie / 新面孔。_",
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

  await writeReport(today, b, c);
  // 更新日期与区域清单（前端从这里发现可用数据与区域列表）
  const dates = (await readdir(DATA_ROOT, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort();
  await writeFile(join(DATA_ROOT, "index.json"), JSON.stringify({ dates, regions: REGIONS }, null, 1));
  console.log(`[${today}] 完成 → data/${today}/report.md（已归档 ${dates.length} 天）`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
