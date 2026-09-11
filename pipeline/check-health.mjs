// CI 健康门禁：daily.yml 在数据提交/同步之后运行本脚本。
// 读 data/index.json 的 health 字段（最新一天的管道自检记录，由 run-all 写入）：
//   · exit 1 → workflow 的"告警 issue"步骤接手，自动开/评论 issue 通知人工
//   · exit 0 → 若有未恢复的告警 issue，workflow 会顺手把它关掉
// 判定口径：
//   · health 记录缺失 = 管道在写 health 之前就崩了（charts/arbitrage 这类硬依赖失败）→ 失败
//   · 缺 key 的"未启用"源（如无 TRUSTMRR_API_KEY）不算失败
//   · 硬依赖（charts/arbitrage/insights）任一失败 → 失败
//   · 软依赖（Web 各源）全部失败 → 失败；个别失败只警告
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAMES = {
  charts: "App 榜单", arbitrage: "搬运机会", show_hn: "Show HN", trustmrr: "TrustMRR",
  indiehackers: "Indie Hackers", producthunt: "Product Hunt", tips: "打赏扫描",
  wxyx: "微信小游戏", hotwords: "抖音热词", wxyx_douyin: "抖音月榜",
  db: "历史入库", insights: "结论层", seo: "SEO 页面",
};
const HARD = ["charts", "arbitrage", "insights"];
const SOFT = ["show_hn", "trustmrr", "indiehackers", "producthunt", "wxyx", "hotwords", "tips"];

let health = null;
try {
  const idx = JSON.parse(await readFile(join(ROOT, "data", "index.json"), "utf8"));
  health = idx.health ?? null;
} catch (err) {
  console.error(`✗ 读不到 data/index.json：${err.message}`);
  process.exit(1);
}
if (!health?.sources) {
  console.error("✗ index.json 无 health 记录：管道可能中途崩溃（或仍是旧版数据），按失败处理");
  process.exit(1);
}

const entries = Object.entries(health.sources);
const failed = entries.filter(([, s]) => !s.ok && !/未启用/.test(s.error ?? ""));
const skipped = entries.filter(([, s]) => !s.ok && /未启用/.test(s.error ?? ""));

console.log(`管道健康度（${health.date}）：${entries.length} 项，正常 ${entries.length - failed.length - skipped.length}，未启用 ${skipped.length}，失败 ${failed.length}`);
for (const [k, s] of failed) console.error(`  ✗ ${NAMES[k] ?? k}：${s.error ?? "无条目"}`);
for (const [k, s] of skipped) console.log(`  - ${NAMES[k] ?? k}：${s.error ?? "未启用"}`);

const hardFailed = failed.filter(([k]) => HARD.includes(k));
const softUp = SOFT.filter((k) => health.sources[k]?.ok !== false);
if (hardFailed.length) {
  console.error(`✗ 核心管道失败：${hardFailed.map(([k]) => NAMES[k] ?? k).join("、")}`);
  process.exit(1);
}
if (!softUp.length && SOFT.some((k) => k in health.sources)) {
  console.error("✗ Web 源全部失败（当天无任何 Web 信号产出）");
  process.exit(1);
}
if (failed.length) {
  console.log(`△ 有失败但未达门禁阈值（核心管道正常），继续：${failed.map(([k]) => NAMES[k] ?? k).join("、")}`);
}
console.log("✓ 健康门禁通过");
