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
- `data/new.xml`、`data/signals.xml`、`data/arbitrage.xml` — 三条 RSS（站点 `/data/*.xml`，随数据卷持久化，每日随流水线重建）

> ⚠️ brief 里的 `newapplications`（新上架 App）RSS 已失效：2026-09-03 实测美区/中国区等全部内容卡死在 7 月初。
> 管道 A 改为「榜单新面孔中上架 ≤30 天的新 App」——比全量新上架噪音流的信号强得多。

## 验证标准（跑 5–7 天后评估）

| 管道 | 通过线 |
|---|---|
| A 新 App | 🆕（≤30天冲榜）每天 ≥1 款，indie 可识别 |
| B 赚钱信号 | 🔥（≤90天上榜）每天 ≥1 个 |
| C 搬运机会 | **每天 ≥3 条让自己都觉得“想试试”的线索** —— 核心判定项 |

## 部署（自有服务器 · GitHub Actions → Docker）

仓库保持私有（免费套餐的私有仓库不能用 GitHub Pages）。部署完全照 `shenzjd.com` 的模式：**push 到 main 后，Actions 构建镜像推到 GHCR，再 SSH 到服务器 `docker pull` + `docker run`**（`.github/workflows/docker.yml`）。

- 容器 = 站点 + 定时管道一体：nginx 监听 80，crond 每天北京时间 04:00 跑 `pipeline/run-all.mjs`（镜像内时区 Asia/Shanghai）。
- 首次启动若无当日快照或 RSS，entrypoint 先跑一轮管道（约 5–6 分钟），期间站点先以空数据服务。
- 服务器侧约定：站点目录 `/opt/1panel/apps/openresty/openresty/www/sites/vibeworthy.shenzjd.com/`，数据卷挂在其 `data/`，宿主机端口 **6712**，环境变量（`TRUSTMRR_API_KEY`）放站点 `index/.env`。
- 仓库 Secrets 需配置（与 shenzjd.com 仓库相同的三件）：`DEPLOY_HOST` / `DEPLOY_USER` / `DEPLOY_PASSWORD`。
- 服务器一次性准备：`docker login ghcr.io`（PAT 带 read:packages，拉私有镜像）；1Panel 建 `vibeworthy.shenzjd.com` 站点反代到 `127.0.0.1:6712`；DNS 加 A 记录。
- 常用运维：管道日志 `docker exec VibeWorthy tail -50 /var/log/pipeline.log`；重跑一轮 `docker exec VibeWorthy node pipeline/run-all.mjs`；备份 = 打包站点的 `data/` 目录。
- 本地调试可用 `docker compose up -d --build`（同样挂 `./data`，端口 127.0.0.1:8088）。
- GitHub Actions 的每日定时已停用，`daily.yml` 仅保留手动触发（workflow_dispatch）用于补跑（结果只进仓库存档，不回传服务器）。

## 可信度分档（brief 2c，不可妥协）

- **验证**（revenue_verified）：App Store 榜单上榜、TrustMRR（支付渠道验证）
- **自报**：Indie Hackers（尚未接入）
- **估算**：评分人数增速推算（尚未启用）
