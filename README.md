# VibeWorthy · 验证期管道

目标：先跑通数据管道、积累几天真实数据，验证“新上架 / 赚钱信号 / 跨区搬运机会”三条线是否有价值，再决定最终产品形态（RSS / 邮件 / App / 小程序）。

## 本地运行

```bash
node pipeline/run-all.mjs          # 今天
node pipeline/run-all.mjs 2026-09-03   # 指定日期
TRUSTMRR_API_KEY=tmrr_xxx node pipeline/run-all.mjs   # 带 TrustMRR（无 key 时自动跳过该源）
```

零依赖（Node 22+，内置 fetch）。全局限速 ~20 req/min（`ITUNES_GAP_MS` 可调），完整一轮约 5–6 分钟。

## 数据源

| 源 | 管道 | 说明 |
|---|---|---|
| Apple 榜单 RSS + Search API | A / B / C | 8 区榜单快照、年轻 App 扫描、跨区 lookup 矩阵（`pipeline/run-charts.mjs`、`run-arbitrage.mjs`） |
| Hacker News Show HN | A | 官方 Algolia API，最近 24h 按热度取前 30（`pipeline/lib/hn.mjs`） |
| TrustMRR | B | 官方 API，收入经支付渠道验证；**摘要式引用**（3 个精选切片 ~4 req/日 + 与昨日快照 diff），条目一律链回原站，遵守其 AUP（`pipeline/lib/trustmrr.mjs`） |

待接入（见 `indie-intel-brief.md`）：Indie Hackers、Product Hunt、Baremetrics、ROSS Index、实体对齐。

## 产出

- `data/<日期>/charts-{区域}.json` — 每日榜单快照：畅销/付费/免费 × 8 个热门区域（美/中/日/韩/台/港/英/德，区域配置在 `pipeline/regions.mjs`，比对依赖历史，从第一天开始积累）
- `data/<日期>/new-entrants.json` — 榜单新面孔（对比上一快照日）+ 全区域年轻 App 扫描（含上架天数、≤90天 🔥 / ≤30天 🆕、疑似 indie 标记）
- `data/<日期>/arbitrage.json` — 管道 C：8 区上架矩阵 + 搬运机会候选（进国/出海/跨区机会）
- `data/<日期>/show-hn.json` — Show HN 最近 24h（管道 A 的 Web 半边）
- `data/<日期>/trustmrr.json` — TrustMRR 每日摘要 + 增量信号（新面孔 / 收入显著变动，diff 基线）
- `data/<日期>/report.md` — 当日人肉审阅报告（含全部管道）
- `/new.xml`、`/signals.xml`、`/arbitrage.xml` — 三条 RSS（站点根目录，每日随流水线重建）

> ⚠️ brief 里的 `newapplications`（新上架 App）RSS 已失效：2026-09-03 实测美区/中国区等全部内容卡死在 7 月初。
> 管道 A 改为「榜单新面孔中上架 ≤30 天的新 App」——比全量新上架噪音流的信号强得多。

## 验证标准（跑 5–7 天后评估）

| 管道 | 通过线 |
|---|---|
| A 新 App | 🆕（≤30天冲榜）每天 ≥1 款，indie 可识别 |
| B 赚钱信号 | 🔥（≤90天上榜）每天 ≥1 个 |
| C 搬运机会 | **每天 ≥3 条让自己都觉得“想试试”的线索** —— 核心判定项 |

## 每日自动运行

推送到 GitHub 后，`.github/workflows/daily.yml` 每天 21:30（北京时间）自动跑一次并把 `data/` 提交回仓库。TrustMRR 源需要先在仓库 Secrets 配置 `TRUSTMRR_API_KEY`（key 在 trustmrr.com 开发者仪表盘申请，标准档 10 req/min）。

## 可信度分档（brief 2c，不可妥协）

- **验证**（revenue_verified）：App Store 榜单上榜、TrustMRR（支付渠道验证）
- **自报**：Indie Hackers（尚未接入）
- **估算**：评分人数增速推算（尚未启用）
