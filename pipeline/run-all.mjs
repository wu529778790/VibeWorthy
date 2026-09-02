// 每日编排：榜单快照（B）→ 新上榜/新 App（A）→ 跨区搬运机会（C）→ 当日报告
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runCharts } from "./run-charts.mjs";
import { runArbitrage } from "./run-arbitrage.mjs";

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
  const brandNew = entrants.filter((a) => a.brand_new);
  const fresh = entrants.filter((a) => a.freshly_verified && !a.brand_new);

  const lines = [
    `# VibeWorthy 每日情报 · ${today}`,
    "",
    `> 数据来源：Apple 官方榜单 RSS / Search API。赚钱证据 = 榜单上榜；可信度分档见 brief。`,
    `> 与 ${b.prev_dir ?? "（首日，无历史快照）"} 比对。`,
    "",
    `## 🆕 管道 A · 新 App 冲榜（上榜且上架 ≤30 天，${brandNew.length} 款）`,
    "",
  ];
  if (brandNew.length) {
    lines.push("| App | 分类 | 开发者 | 榜位 | 上架天数 | indie? |", "|---|---|---|---|---|---|");
    lines.push(table(brandNew, [
      (a) => `[${a.name}](${a.url ?? ""})`,
      (a) => a.category ?? "-",
      (a) => a.developer ?? "-",
      (a) => `${a.region.toUpperCase()} ${a.chart} #${a.rank}`,
      (a) => String(a.age_days ?? "?"),
      (a) => a.is_indie == null ? "?" : a.is_indie ? "是" : "否",
    ]));
  } else {
    lines.push("_今日无。_");
  }
  lines.push(
    "",
    `## 🔥 管道 B · 老 App 新上榜被验证（榜单新面孔中上架 ≤90 天，${fresh.length} 款；全部新面孔 ${b.entrant_count} 个）`,
    "",
  );
  if (fresh.length) {
    lines.push("| App | 分类 | 开发者 | 榜位 | 上架天数 | indie? |", "|---|---|---|---|---|---|");
    lines.push(table(fresh, [
      (a) => `[${a.name}](${a.url ?? ""})`,
      (a) => a.category ?? "-",
      (a) => a.developer ?? "-",
      (a) => `${a.region.toUpperCase()} ${a.chart} #${a.rank}`,
      (a) => String(a.age_days ?? "?"),
      (a) => a.is_indie == null ? "?" : a.is_indie ? "是" : "否",
    ]));
  } else {
    lines.push("_今日无。_");
  }
  lines.push(
    "",
    `## 🌍 管道 C · 跨区搬运机会（检查 ${c.checked} 款，命中 ${c.opportunities} 条）`,
    "",
  );
  const opps = c.results.filter((r) => r.arbitrage_hint);
  if (opps.length) {
    lines.push("| App | 分类 | 信号 | 证据 |", "|---|---|---|---|");
    lines.push(table(opps, [
      (a) => `[${a.name}](https://apps.apple.com/us/app/id${a.id})`,
      (a) => a.category ?? "-",
      (a) => a.arbitrage_hint,
      (a) => a.regions.us?.evidence ?? a.regions.cn?.evidence ?? "-",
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

  console.log(`[${today}] 管道 B：榜单快照 + 新上榜比对…`);
  const b = await runCharts(DATA_ROOT, today);
  console.log(`  基线 ${b.prev_dir ?? "无（首日）"}：新面孔 ${b.entrant_count}，🆕≤30天 ${b.brand_new}，🔥≤90天 ${b.freshly_verified}`);

  console.log(`[${today}] 管道 C：跨区搬运矩阵…`);
  const c = await runArbitrage(DATA_ROOT, today);
  console.log(`  检查 ${c.checked} 款，命中 ${c.opportunities} 条搬运机会`);

  await writeReport(today, b, c);
  // 更新日期清单（静态站用它发现可用数据，无需目录列举）
  const dates = (await readdir(DATA_ROOT, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort();
  await writeFile(join(DATA_ROOT, "index.json"), JSON.stringify(dates, null, 1));
  console.log(`[${today}] 完成 → data/${today}/report.md（已归档 ${dates.length} 天）`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
