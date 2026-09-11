# VibeWorthy · 验证期管道

目标：先跑通数据管道、积累几天真实数据，验证“新上架 / 赚钱信号 / 跨区搬运机会”三条线是否有价值，再决定最终产品形态（RSS / 邮件 / App / 小程序）。

## 本地运行

```bash
npm run dev                        # 本地预览页面（http://localhost:8088/）
node pipeline/run-all.mjs          # 今天
node pipeline/run-all.mjs 2026-09-03   # 指定日期
TRUSTMRR_API_KEY=tmrr_xxx node pipeline/run-all.mjs   # 带 TrustMRR（无 key 时自动跳过该源）
# 或把 key 写进 .env（已被 .gitignore 排除）：source .env && node pipeline/run-all.mjs
```

零依赖（Node 22+，内置 fetch）。全局限速 ~20 req/min（`ITUNES_GAP_MS` 可调），完整一轮约 5–6 分钟。

## 数据源

| 源 | 管道 | 说明 |
|---|---|---|
| Apple 榜单 RSS + Search API | A / B / C | 8 区榜单快照、年轻 App 扫描、跨区 lookup 矩阵（`pipeline/run-charts.mjs`、`run-arbitrage.mjs`） |
| Hacker News Show HN | A | 官方 Algolia API，最近 24h 按热度取前 30（`pipeline/lib/hn.mjs`） |
| TrustMRR | B | 官方 API，收入经支付渠道验证；**摘要式引用**（3 个精选切片 ~4 req/日 + 与昨日快照 diff），条目一律链回原站，遵守其 AUP（`pipeline/lib/trustmrr.mjs`） |
| Indie Hackers | A / B | 公开 SSR 目录页 `?sorting=recently-added`（18 条/页，1 req/日），与昨日 diff 得新面孔；收入为**自报**（`pipeline/lib/indiehackers.mjs`） |
| Product Hunt | A | 官方 Atom feed（`/feed`，零 key），最近 24h 新 launch（`pipeline/lib/producthunt.mjs`） |
| 打赏渠道扫描 | D | 扫当日 Web 条目指向的产品站，检测公开打赏渠道（Buy Me a Coffee / Ko-fi / GitHub Sponsors / FUNDING.yml）；域名级缓存 14 天不重抓，每日上限 20 站（`pipeline/lib/tips.mjs`） |
| 微信小游戏双榜 | E | 腾讯应用宝官方网页版榜（SSR 解析，robots 未禁）：畅销榜（收入排名代理，官方只出名次无流水）+ 新游榜（新面孔），与昨日 diff 得新进榜/跃升 ≥5 名（`pipeline/lib/wxyx.mjs`） |
| 抖音热词 | E | 抖音官方热榜公开 JSON 接口（零 key），Top50 热词 + 热值，自动标记游戏相关词——选题风向信号（`pipeline/lib/hotwords.mjs`） |
| 抖音小游戏月榜 | E | 抖音无官方公开收入榜；ADX（DataEye）月度 Top100 经 GameLook 发布，正文摘要 Top10 + 链回原文，当月已抓过自动跳过（`pipeline/lib/wxyx-douyin.mjs`） |

明确不接的源：**Baremetrics Open Startups**（MRR 由 JS 异步填充，无依赖抓不到）与 **ROSS Index**（表格 JS 渲染且季度更新，对日更 feed 价值低）。**大厂过滤**：知名公司产品（`pipeline/lib/brands.mjs` 名单 + 名下 App 数 ≥6）tier=brand，报告与前端默认隐藏——上榜的沃尔玛对选品没有参考价值；同一 App 多区在榜跨区去重（`pipeline/lib/dedupe.mjs`）。

## 产出

- `data/<日期>/charts-{区域}.json` — 每日榜单快照：畅销/付费/免费 × 8 个热门区域（美/中/日/韩/台/港/英/德，区域配置在 `pipeline/regions.mjs`，比对依赖历史，从第一天开始积累）
- `data/<日期>/new-entrants.json` — 榜单新面孔（对比上一快照日）+ 全区域年轻 App 扫描（含上架天数、≤90天 🔥 / ≤30天 🆕、疑似 indie 标记）
- `data/<日期>/arbitrage.json` — 管道 C：8 区上架矩阵 + 搬运机会候选（进国/出海/跨区机会）+ 进国候选的国区“疑似同类”检索（克隆检测 v1：App Store 国区关键词搜索，启发式结果需人工复核；安卓市场/小程序对齐是 v2）
- `data/<日期>/show-hn.json` — Show HN 最近 24h（管道 A 的 Web 半边）
- `data/<日期>/trustmrr.json` — TrustMRR 每日摘要 + 增量信号（新面孔 / 收入显著变动，diff 基线）
- `data/<日期>/indiehackers.json` — Indie Hackers 最新列表（自报收入）+ 新面孔 diff
- `data/<日期>/producthunt.json` — Product Hunt 最近 24h 新 launch
- `data/<日期>/tips.json` — 打赏渠道扫描结果（候选/实抓/命中）
- `data/<日期>/wxyx.json` — 微信小游戏双榜快照（畅销 Top20 + 新游 Top20，含排名变动与新进榜信号）
- `data/<日期>/hotwords.json` — 抖音热词 Top50（含游戏相关词标记）
- `data/<日期>/wxyx-douyin.json` — 抖音小游戏月榜（ADX/GameLook 摘要，月更，当月仅一份）
- `data/<日期>/report.md` — 当日人肉审阅报告（含全部管道 + 结论列 + 运行健康度行）
- `data/insights.json` — **结论层**：近 28 天历史聚合 + Build/Watch/Skip 判定 + 一句话理由（见下）
- `data/<日期>/verdicts.json` — 当日判定快照（不可变）：结论层规则日后调整时，历史判定的语义不漂移；也是判定回看的数据源
- `data/retro.json` — **判定回看**：拿 14–27 天前的判定快照对照当前结论层，统计"当时判 build 的，现在还在吗"。build 掉队名单直接进日报告警——建议做不是免费的，命中率要记账
- `data/<日期>/health.json` — 当日管道自检记录（各源 ok / 条目数 / 错误信息，缺 key 记为"未启用"而非故障）
- `data/douyin-month.json` — 抖音小游戏月榜最新快照（月更源只落在某一天，管道每日镜像到根目录供前端稳定读取，避免按日目录 404）
- `data/index.json` — 日期清单 + 区域列表 + `sources`（各可选源的首现日期，如 `wxyx: 2026-09-08`）+ `health`（最新一天的源健康度）；前端据此跳过"该日期尚无此文件"的请求（避免 404 噪音），并在某源当日未抓到时展示提示条——"源故障"和"今日无信号"必须可区分
- `data/new.xml`、`data/signals.xml`、`data/arbitrage.xml`、`data/web.xml` — 四条 RSS（站点 `/data/*.xml`，随数据卷持久化，每日随流水线重建）
- `data/weekly-digest.md` — 每周精选草稿（跨 7 天快照聚合去重：在榜天数、最高分搬运机会含疑似同类）。**发送前需人工精选**，粘贴到邮件工具手动发出；这是未来付费单元（每周 3–5 条可执行机会 + 证据链）的原型
- `data/pages/` — 管道生成的 SEO 静态页（文章 / 周报页 / 每日归档页 / 榜单页 / 首页文字版片段，见「SEO」一节）
- `data/sitemap.xml` — sitemap，每日重生成（首页 + 周报 + 全部每日归档页 + 24 个榜单页）
- `data/<32位十六进制>.txt` — IndexNow 站点归属密钥文件（首次运行自动生成，见「SEO」一节的收录提交）

页面为两级导航：顶部先切 **iOS App / Web 产品** 平台（Web 平台下不再出现 App Store 分类/地区筛选），平台内再分「全部 / 新动态 / 赚钱信号 /（App 专属）搬运机会」。Web 侧信号分三档：新发布（PH / Show HN / IH 新面孔，社区自荐）→ 验证收入（TrustMRR）→ 自报收入（IH ≥ $100/mo），与「口径与边界」的可信度分档一一对应。

> ⚠️ brief 里的 `newapplications`（新上架 App）RSS 已失效：2026-09-03 实测美区/中国区等全部内容卡死在 7 月初。
> 管道 A 改为「榜单新面孔中上架 ≤30 天的新 App」——比全量新上架噪音流的信号强得多。

## SEO：把每日数据变成可抓取的静态页

站点主体是「JS 拉 JSON 再渲染」（`assets/app.js`），爬虫（尤其百度）看到的是空骨架，全站原本只有首页一个可索引 URL。
`pipeline/lib/seo.mjs` 在管道末尾把同一份数据落成静态 HTML——程序化 SEO（pSEO）：URL 稳定、每日新增、互相内链、带结构化数据。

| URL | 文件 | 说明 |
|---|---|---|
| `/articles/<slug>/` | `content/<slug>.md` → `data/pages/articles/<slug>/index.html` | 内容层文章：由 `content/*.md` 的 front matter 驱动，零依赖 Markdown 渲染（`pipeline/lib/markdown.mjs`）。pSEO 页面拿不到外链，文章才是能建立可信度与外链的资产 |
| `/articles/` | `data/pages/articles/index.html` | 文章列表（`Blog` 结构化数据） |
| `/daily/<日期>/` | `data/pages/daily/<日期>/index.html` | 每日归档页：新 App 冲榜 / 赚钱信号 / 搬运机会 / 小游戏 / Web 动态 / 抖音热词，含结论理由与 App Store 链接，URL 永久保留 |
| `/daily/` | `data/pages/daily/index.html` | 日报总目录（全部日期 + 各日条目数）。条目数缓存于 `data/pages/daily-counts.json`，总目录不必每天重读大 JSON |
| `/weekly/<ISO周>/` | `data/pages/weekly/<ISO周>/index.html` | 周报页：按 ISO 周（如 `2026-W37`）把 7 天快照跨日去重，按**本周在榜天数**排序——日流给不出的持续性信号，也是邮件版「每周精选」的公开原型 |
| `/weekly/` | `data/pages/weekly/index.html` | 周报总目录 |
| `/chart/<地区>/<榜单>/` | `data/pages/chart/<地区>/<榜单>/index.html` | 榜单页：8 区 × 畅销/付费/免费 = 24 个固定 URL，吃「美区 App Store 畅销榜」这类长尾词 |
| `/chart/` | `data/pages/chart/index.html` | 榜单总目录 |
| `/sitemap.xml` | `data/sitemap.xml` | 每日重生成（含 `lastmod`） |
| 首页底部「今日情报 · 文字版」 | `index.html` 的 `<!--SEO:DAILY:START-->…<!--SEO:DAILY:END-->` 区间 | 管道每天重写该区间：让主页有可爬正文，并提供通往周报 / 归档页 / 榜单页的内链 |
| `/<32位十六进制>.txt` | `data/<key>.txt` | IndexNow 归属密钥文件（内容即密钥），由 nginx 的 regex location 从数据卷暴露，带 `X-Robots-Tag: noindex` |

**收录提交**（`pipeline/lib/submit.mjs`，管道末尾执行，失败不影响数据产出）：

- **IndexNow**：免费即时收录协议，Bing / Yandex / DuckDuckGo 共用。密钥由管道首次运行随机生成并写进数据卷（随 `data/` 提交与同步），**不需要配任何 Secret**；要固定密钥可设 `INDEXNOW_KEY`。数据卷里没有密钥文件时站点根路径会 404，IndexNow 校验失败属正常降级，下次运行即恢复。
- **百度主动推送**：需要 `BAIDU_PUSH_TOKEN`（站长平台「普通收录 → 主动推送」的 token）；未配置则自动跳过。百度对新站有每日配额，这里只推最值得收录的前 20 个 URL。
- **Google** 没有推送接口，靠 sitemap + Search Console（手动提交一次即可）。
- **安全阀**：只有 CI（或显式 `SEO_SUBMIT=1`）才真正发起提交，本地跑管道不会去骚扰搜索引擎。

- **nginx 映射**（`docker/nginx.conf`）：`/daily/`、`/chart/` 用 `root /usr/share/nginx/html/data/pages` 指向数据卷——页面随每日管道立即生效，**不需要重建镜像**（页面样式例外，见下条）；`/sitemap.xml` 先取数据卷、再回退镜像内的静态副本。
- **改样式要重新部署**：生成页的 CSS 是 `assets/seo.css`（打进镜像），改了必须 push 触发重建；页面内容则走数据卷。
- **写入规则（避免 git 噪音）**：今天必重生成（同日可能重跑）；历史日期只在「页面文件缺失」或「生成器 `GEN` 版本号变化」时补生成。周报页同理：含今天的周每次重生成，已过去的周内容冻结（窗口末日变化才重写），旧页面不会被无意义改写。
- **首页不会被整文件重写**：只替换两个标记之间的内容；标记缺失或重复时跳过并打日志，绝不动 `index.html` 其他部分。
- **合规**：TrustMRR 的 AUP 禁止批量转载与「为 SEO 而生的公开数据页」，因此生成页里 TrustMRR 条目只保留项目名 / 分类 / 链回原站，**不落具体收入数值**（数值仍留在站内交互页）。
- **robots**：`/data/` 整体 Disallow（原始 JSON 没有页面价值），用更长的 `Allow: /data/*.xml` 保住 RSS 可抓；站点根路径的散装文件（IndexNow 密钥、各站长平台验证文件）走单独的 regex location，不受影响。
- **站长平台验证文件**：nginx 有一条「根路径单段文件」规则（`^/[A-Za-z0-9_.-]+[.](txt|html|xml)$`），会**优先从数据卷取同名文件**。所以 Google / 百度给的验证文件直接丢进 `data/` 并跑一次管道就生效，不必改 Dockerfile、也不必重建镜像；镜像内的同名文件仍作兜底。
- **追加文章**：在 `content/` 新建 `<slug>.md`，写 front matter（`title` / `date` / `description` / `tags`），提交后手动触发一次 `daily-intel` 工作流即可生成 `/articles/<slug>/`（或等次日自动跑）。带 `draft: true` 的文件不发布——社交平台短文草稿放在 `content/drafts/`。
- **第二期待办**：单品详情页 `/app/<地区>/<id>/`（吃「搜具体 App 名」的长尾，但页面数量增长快、内容偏薄，需要先想清楚如何控制）、把文章同步发到即刻 / 小红书 / 公众号并带链接（这是真正的外链来源）、Google Search Console 与百度站长平台各提交一次并观察收录曲线。

## Turso 历史库 + 结论层 + MCP

数据按日期存目录不可查询的问题由 **Turso(libSQL)** 解决（免费档，按行读计费——读操作要省）：

- **写入**：每日管道跑完 `pipeline/lib/db-sync.mjs` 把当日快照 upsert 入库（榜单全量 / 年轻 App / Web 信号 / 搬运机会），幂等可重跑，**只写不读**。
- **读取**：每天只在 `insights.mjs` 聚合时发**一次批量查询**（拉 28 天窗口回 Node 聚合）。结果落成 `data/insights.json` 静态文件——**前端与 MCP 一律只读静态文件，永远不直连数据库**；这是读量的根本控制。
- **结论层**：`insights.mjs` 给每个信号算 Build/Watch/Skip + 一句话理由（规则：规模+持续性+趋势占两项以上→build；有势头证据不足→watch；单日尖峰→skip 不展示）。report.md、weekly-digest.md 加结论列，前端列表加结论 chip（悬停看理由）。
- **判定回看**（`lib/retro.mjs` → `data/retro.json`）：结论层要有自己的成绩单。每天的判定先快照到 `data/<日期>/verdicts.json`（不可变，规则调整后历史语义不漂移），回看拿 14–27 天前的快照对照当前结论层：当时判 build/watch 的条目现在仍被追踪吗？"掉队"（从结论层消失）的 build 判定直接列进日报——这是判定规则最直接的证伪信号，命中率攒起来后回过头校准规则（BUILD_CAP、天数阈值等）。
- **MCP**（`mcp/server.mjs`，零依赖）：把情报接进 Claude / ChatGPT 用自然语言查。
  - stdio（Claude Desktop / Claude Code）：`node mcp/server.mjs`，env 带 `TURSO_*`；
  - HTTP（ChatGPT connectors，无状态）：`node mcp/server.mjs --http 8787`，可选 `MCP_TOKEN` 校验 Bearer；
  - 4 个工具：`today_signals` / `opportunity_leaders` / `app_history` / `tip_channels`；
  - 读控制：**名字解析走本地 `data/app-index.json`（管道每日生成，零 DB 读）**，历史轨迹用单条按索引（`idx_appsig_app`）的 IN 查询，结果缓存 6h；每日读预算（`MCP_DB_BUDGET`，默认 100 次）用尽自动降级为静态文件答案。
  - 读量盘点：前端 0；insights 每日一次批量 ~1 万行；MCP 每次历史查询 ~几十行。免费额度（10 亿行读/月）余量极大。
- DB 不可用全程降级：insights 回退本地 JSON 文件聚合，管道不中断。

环境变量（`.env` / GitHub Secrets）：`TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN`（留空则跳过入库，其余照常）、`MCP_TOKEN`、`MCP_DB_BUDGET`。

## 验证标准（跑 5–7 天后评估）

| 管道 | 通过线 |
|---|---|
| A 新 App | 🆕（≤30天冲榜）每天 ≥1 款，indie 可识别 |
| B 赚钱信号 | 🔥（≤90天上榜）每天 ≥1 个 |
| C 搬运机会 | **每天 ≥3 条让自己都觉得“想试试”的线索** —— 核心判定项 |

## 邮件订阅收集（验证期最高优先级）

定位收窄为「出海中文开发者」后，第一件事不是加功能，而是开始积累“有没有人要”的证据。Hero 区有内联订阅表单（`#subscribe`），两种模式由 `index.html` 底部的 `VW_SUBSCRIBE` 配置切换：

- **过渡期（Day 1 可用，零依赖）**：Cloudflare 后台给域名开 **Email Routing**，把 `subscribe@shenzjd.com`（或换成你想要的地址，同步改 `VW_SUBSCRIBE.email`）转发到私人邮箱。访客提交时打开其邮件客户端发一封订阅请求，你人肉归档。
- **正式期**：注册 ESP（推荐 Resend，免费 3000 封/月；读者大量 QQ 邮箱时补阿里云邮件推送）拿到提交端点，填进 `VW_SUBSCRIBE.endpoint`（接收 `POST {email, source}`），表单自动切 API 模式，mailto 兜底退役。DNS 按服务商指引加 SPF/DKIM/DMARC（发信用子域名，如 `news.shenzjd.com`，与主域名信誉隔离）。

每周精选发送：`data/weekly-digest.md` 人工精选后经 ESP 发出（量大前手动发即可）。**止损信号**：60 天内现有流量换不来 50 个邮箱订阅 → 问题在分发不在产品，转去做即刻/V2EX/小红书/出海社群的手动分发。

## 商业化方向（第一性原理分析的结论）

当前形态（日更数据流 + 公开页面）离商业化有三个结构性缺口：**没有触达渠道（无邮件/无 analytics，连“有没有人看”都无法测量）**、**价值单位错位（用户要买的是“本月 3 条可执行机会 + 证据链”，不是每天 150 行原始数据）**、**零护城河（所有源公开免费，国内已有七麦/点点数据做 App 情报）**。因此方向上：

1. **出海线优先加厚**：中国开发者 → 英语市场 Web 产品（无版号问题），这条线目前只有 TrustMRR 摘要，是最薄的，也是最值钱的。Indie Hackers（自报）、Product Hunt（新 launch）、Baremetrics Open Startups（开放 MRR）都往这条线上接。
2. **中国市场“已有克隆”检测**：抓国内应用市场/小程序做实体对齐——“未上架国区”最大的原因不是没人想到，而是已有本土克隆但名字不同。跨区矩阵检测不到克隆，补上这一步才是七麦也不做的真差异化。
3. **git JSON → SQLite**：历史快照唯一随时间复利，但按日期存目录不可查询。真正值钱的是“过去 6 个月所有上架 60 天内冲进付费榜前 100 的 App”这种纵向查询。
4. **日流 → 高分即时告警 + 每周精选邮件**：indie 选项目是月度/季度级决策，日更流没有留存；可执行度高的信号值得推出去，而不是等人来看。

**但以上全部排在“先建立触达和测量”之后——没有邮件渠道和 analytics，一切验证都是空谈。**

## 部署与每日运行（全私有 · Actions 跑管道 + 服务器静态服务）

仓库保持私有（免费套餐的私有仓库不能用 GitHub Pages），**数据也不出私有仓库**：

- **每天 04:00（北京时间）**：`.github/workflows/daily.yml` 跑 `pipeline/run-all.mjs` → `data/` 提交回本仓库存档 → scp 同步到服务器站点目录下的 `data/`。TrustMRR key 只放仓库 Secrets（`TRUSTMRR_API_KEY`），服务器上不需要任何凭据。
- **无人值守 ≠ 无人知晓**：每日任务带两层告警。① 运行尾部自检（run-all 给每个源记 ok/条目数/错误 → `health.json` + `index.json` 的 `health` 字段）；② 数据同步之后跑 `pipeline/check-health.mjs` 门禁——核心源（榜单/搬运/结论层）失败或 health 缺失（管道中途崩溃）时 exit 1，workflow 自动开/评论标题为「daily-intel 异常」的 issue；某次运行恢复正常会自动关闭它。缺 key 的"未启用"源不算失败。前端在最新数据有源失败时于统计条上方展示提示条，日报头部有对应的健康度行。
- **代码更新**：push 到 main → `.github/workflows/docker.yml` 构建纯 nginx 镜像推 GHCR → SSH 到服务器 `docker pull` + `docker run`（照 `shenzjd.com` 的模式）。
- 容器只做静态服务：nginx 读镜像内的页面 + 只读挂载的 `data/` 数据卷，宿主机端口 **6712**，容器内没有定时任务和引导逻辑（数据未就位时页面正常打开、暂无当日数据）。
- 服务器侧约定：站点目录 `/opt/1panel/apps/openresty/openresty/www/sites/vibeworthy.shenzjd.com/index/`，其下 `data/` 为数据卷；1Panel 建 `vibeworthy.shenzjd.com` 站点反代到 `127.0.0.1:6712`，DNS 加 A 记录。若 GHCR 镜像设为私有，服务器需 `docker login ghcr.io` 一次（PAT 带 read:packages）。
- 仓库 Secrets（与 shenzjd.com 仓库同值）：`DEPLOY_HOST` / `DEPLOY_USER` / `DEPLOY_PASSWORD` / `TRUSTMRR_API_KEY`，另有 `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`（Turso 控制台建库获取）；`BAIDU_PUSH_TOKEN` 可选（不配则只走 IndexNow）。
- 访问统计（可选）：Cloudflare Dashboard → Web Analytics 建站点拿 token → 仓库 Secret `CF_BEACON_TOKEN`；下次 push 构建镜像时自动注入页面。不配置则页面无任何统计脚本。
- 手动补跑某天：Actions 手动触发 `daily-intel`（跑完自动同步服务器）；或本地 `node pipeline/run-all.mjs 2026-09-04`。
- 备份：数据同时存在于 GitHub 仓库与服务器 `data/` 目录，天然两份。
- 本地调试：`docker compose up -d --build`（挂 `./data`，端口 127.0.0.1:8088）。

## 可信度分档（brief 2c，不可妥协）

- **验证**（revenue_verified）：App Store 榜单上榜、TrustMRR（支付渠道验证）
- **自报**：Indie Hackers（已接入，`pipeline/lib/indiehackers.mjs`）
- **自愿付费**（打赏）：公开打赏渠道（BMC / Ko-fi / GitHub Sponsors）——不付费也能用仍有人掏钱，强需求信号；公开打赏 ≠ 全部收入（`pipeline/lib/tips.mjs`）
- **估算**：评分人数增速推算（尚未启用）；微信小游戏畅销榜排名（官方榜只出名次无流水，排名上升 = 收入上升的代理信号，`pipeline/lib/wxyx.mjs`）
