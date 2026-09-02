# 项目交接文档：VibeWorthy（Indie 情报站）

> 本文档由前期调研总结而来，交给独立的 AI/开发者执行。请假设读者没有任何上下文。
> 项目名已定为 **VibeWorthy**（寓意：vibe coding 做出来的东西，worthy 吗？）。域名请优先查询 vibeworthy.dev / vibeworthy.tech / vibeworth.dev 等变体（.com 未确认，需在注册商用 whois 核实）。

## 1. 项目目标

面向刚开始做一人公司 / indie hacking 的开发者，提供一份**每日更新的数据源（RSS + JSON API）**，回答三个问题：

1. **最新动态**：大家都在开发什么？最近新上架的 App / 新上线的 Web 产品有什么？
2. **筛选赚钱项目**：哪些是真正被验证能挣钱的？挣了多少？
3. **寻找搬运机会**：海外火的国内还没有（搬进国），或国内火的海外没有（做出海），有哪些候选？

背景：Web Coding（AI 辅助编程建站）正火，大量开发者想用一人公司模式做 SaaS/小工具/App。市面上缺一个把"点子 + 真实收入数据 + 跨区套利信号"聚合起来的开放数据源。我们做聚合层，不自己生产数据。

## 2. 数据源清单（均已实际验证）

### 2a. App Store 移动端（数据质量最好，全官方 API，零法律风险）

> **⚠️ 2026-09-03 勘误（代码实测）**：`newapplications` 新上架 feed 已失效——美区/中国区/日区等全部内容卡死在 2026-07 初（feed.updated 仍显示当日，勿信）。榜单类 RSS（topfree/toppaid/topgrossing）经与 Apple 新官方源（rss.applemarketingtools.com）交叉验证仍 100% 新鲜可用，但新官方源不支持 top-grossing。因此「管道 A 新上架流」改为「榜单新面孔中上架 ≤30 天的新 App」，见 pipeline/run-charts.mjs。

**已验证可用（2026-09-03 实测）**：

- **iTunes Search API（官方，免费，无需认证）**
  - `GET https://itunes.apple.com/search?term=xxx&country=cn&entity=software&limit=N`：关键词搜索，返回名称、完整介绍、分类、价格、内购、开发者、评分、发布日期。`country` 支持 155 个区域，中国区返回本地化数据（中文分类名等）。
  - `GET https://itunes.apple.com/lookup?id=<appId>&country=<cc>`：按 App ID 精确查询，`country` 可切换区域。**同一 App 在各区是否上架、各区表现，一次查询可判断**（实测微信 ID=414478124：US 返回 "WeChat"、CN 返回 "微信"、JP 返回 "WeChat"）。
  - 限速：官方建议约 20 req/min/IP，每日批处理足够。
- **旧版 iTunes RSS（官方，仍然存活，勿信"已废弃"的旧资料）**
  - `GET https://itunes.apple.com/<cc>/rss/newapplications/limit=200/json`：**新上架 App feed**。实测 feed.updated 为前一日，是活接口。**坑：排序是旧→新**，抓回后需按 `releaseDate` 字段自行过滤。单次最多 200 条。
  - `GET https://itunes.apple.com/<cc>/rss/topgrossingapplications/limit=200/json`：**畅销榜**（实测中国区正常返回）。另有 `topfreeapplications`、`toppaidapplications`。
  - 上述 RSS 可尝试 `/genre=<id>` 分类参数，但实测组合参数不稳定（limit 可能被忽略），建议抓全量后客户端过滤。

**重要限制**：App Store **不公开收入数据**。精确收入是 Sensor Tower / Appfigures / 七麦数据（付费商业产品）的业务。我们的"赚钱信号"来源：
1. 畅销榜/付费榜上榜本身就是赚钱证明；
2. **强信号：上架 ≤90 天就进入畅销榜/付费榜的新面孔**（刚被市场验证）；
3. 评分人数增速做粗略估算（仅供参考，必须标注为估算）。

**独立开发者识别**：`sellerName` + 该开发者名下 App 数量（用 Search API `attribute=softwareDeveloper` 查询），名下 1-2 个 App 的大概率是 indie。

### 2b. Web / SaaS 端

- **TrustMRR（trustmrr.com，Marc Lou 出品）——有官方免费 API**，文档 https://trustmrr.com/docs/api ：
  - `GET /startups`（列表，支持排序/分页/收入筛选）；`GET /startups/{slug}`（详情：技术栈、联创、扩展指标）
  - API key 以 `tmrr_` 开头，开发者仪表盘免费申请；限速标准 10 req/min、高级 60 req/min；响应带 `X-RateLimit-*` 头
  - 数据经 Stripe / RevenueCat / Superwall / Creem 验证，每小时更新
  - **法律限制（重要）**：API 可接受使用政策禁止"克隆业务"和"批量转载（bulk republication）"。只能做**每日增量摘要/聚合引用**（少量精选、注明来源、链接回原站），绝不能全量镜像或做公开 SEO 页面。
- **Indie Hackers Products**（https://www.indiehackers.com/products ）：服务端渲染，产品名、描述、月收入无需登录可见；完整目录需注册；"Load More" 动态加载。收入多为 self-reported（自报，水分大），少量 verified。
- **其他**：
  - Baremetrics Open Startups（https://baremetrics.com/open-startups）：真实 MRR/churn，质量高但项目少
  - ROSS Index（https://runacap.com/ross-index/）：GitHub star 增速排名的开源创业公司，季度更新
  - Product Hunt：官方 API，新点子趋势
  - Hacker News：完全开放的 Firebase API（https://github.com/HackerNews/API），可抓 Show HN

### 2c. 数据可信度原则

`revenue_verified` 必须作为一等字段如实标注：TrustMRR / 畅销榜 = 经验证；Indie Hackers = 自报；评分增速推算 = 估算。UI/RSS 文案严格区分三档。**这是产品差异化的核心，不可妥协。**

## 3. 产品设计

### 三条数据管道（对应三个目标）

**管道 A：新动态流**
- App Store：每日抓美区/中国区（可扩展日区、台区）`newapplications` RSS，按 releaseDate 过滤出 24h 新上架
- Web：Product Hunt 每日新 launch + Show HN
- 输出：按分类聚合的"今日新上架"，附一句话简介

**管道 B：赚钱信号流**
- App Store：每日比对畅销榜/付费榜 vs 历史快照，找出**新上榜者**，特别标记上架 ≤90 天的新面孔
- TrustMRR：每日增量（新上架待售项目、收入显著变化者）
- Indie Hackers：自报收入显著增长者
- 输出：每日"被验证的赚钱信号"榜单，每条附证据（上榜位置/收入来源/验证渠道）

**管道 C：搬运机会流（差异化核心，其他站都没有）**
- 对管道 A/B 中的热门 App 做跨区矩阵查询（lookup 各 storefront）：`US 火但 CN 无` → 进国候选；`CN 火但 US 无` → 出海候选
- 进阶：同名/同类 App 在多区由不同开发者上架的模式检测（A 在美区做了一个、B 在中国区抄了一个）
- 输出：每日搬运机会清单，附原 App 链接、原区表现、目标区空缺证据

### 核心数据模型（草案，可调整）

```json
{
  "id": "stable-slug-or-hash",
  "name": "MonitUp",
  "platform": "web | ios | android",
  "url": "https://example.com",
  "tagline": "一句话简介",
  "description": "完整介绍（App Store 直接有官方文案）",
  "categories": ["productivity", "ai"],
  "revenue_monthly": 9200,
  "revenue_verified": true,          // false = self-reported / 估算
  "verification_source": "stripe | top-grossing-chart | self-reported | estimate",
  "asking_price": 98000,             // marketplace 有则填
  "valuation_multiple": 0.9,
  "mom_growth": 0.12,
  "developer": { "name": "...", "is_indie": true, "app_count": 2 },
  "regions": {                       // 管道 C：跨区上架矩阵
    "us": { "available": true,  "chart": "grossing #37" },
    "cn": { "available": false },
    "jp": { "available": true,  "chart": null }
  },
  "arbitrage_hint": "US hot, not on CN store",   // 可空
  "first_seen": "2026-08-01",
  "signals": {
    "trustmrr": { "slug": "monitup" },
    "indiehackers": { "product_id": "..." },
    "appstore": { "track_id": 414478124 }
  },
  "sources": ["https://apps.apple.com/..."],
  "updated_at": "2026-09-03T08:00:00Z"
}
```

### 输出物

1. **RSS feeds**：每日一更，可按管道拆分（`/new.xml`、`/signals.xml`、`/arbitrage.xml`），条目附"为什么值得关注"一句话
2. **JSON API / 静态 JSON**：`/feed.json`（当日）、`/all.json`（全量归档，含历史快照）
3. **每日摘要页**（可选，后期）：三榜单——新上架、赚钱信号、搬运机会

## 4. 推荐架构（简单优先）

- **抓取**：GitHub Actions 定时任务（每天 1-2 次），Node/TypeScript 脚本
  - App Store：官方 API/RSS，注意 ~20 req/min 限速（跨区矩阵查询量大，需排队 + 增量策略：只对当日新面孔/上榜者做全矩阵查询，不是全库）
  - TrustMRR：官方 API + key（GitHub Secrets），分页 + 增量拉取
  - Indie Hackers：SSR 页面解析，控制频率（每天几十个请求以内），尊重 robots.txt，不绕登录墙
  - Product Hunt：官方 GraphQL API（需申请 token）；HN：Firebase API
- **存储**：Git 仓库内的 JSON/SQLite 文件即数据库（历史快照按日期提交），不引入服务器。**榜单比对依赖历史快照，从第一天起就要存。**
- **发布**：静态托管（GitHub Pages 或 Cloudflare Pages），RSS/JSON 全部为静态文件
- **降级策略**：单源挂掉不影响整体 feed；每源独立解析器 + 独立重试

## 5. 约束与注意事项

1. **TrustMRR AUP**：只做摘要聚合 + 署名 + 链回原站；不做全量转载、公开 SEO 页面、克隆站点
2. **App Store**：全官方 API 无灰色地带，但注意限速，勿把 lookup 矩阵打成全库扫描
3. **Indie Hackers**：只抓公开数据，不绕登录墙，控制频率
4. **数据可信度**：`revenue_verified` 如实标注，估算必须标估算（见 2c）
5. **跨区查询的语义坑**：某 App 在某区查不到 ≠ 没人搬运过，可能是下架/改名；同名不同开发者 = 疑似仿品，需人工复核规则
6. **实体对齐**：同一项目多源出现时合并为一条（域名/包名归一化），允许人工修正
7. **API key 安全**：凭证全放环境变量/GitHub Secrets

## 6. 建议的实施顺序

1. **管道 A 的 App Store 部分**先跑通：newapplications RSS → 过滤 → 归一化 → RSS/JSON 输出 → Actions 定时 → Pages 发布（全官方源，一两天可上线，最早见效）
2. 加入管道 B 的 App Store 榜单快照与"新上榜"比对（历史快照开始积累）
3. 加入 TrustMRR 单源管道（官方 API，注意 AUP 限摘要）
4. 加入管道 C：对新上榜/热门 App 做跨区矩阵，生成搬运机会清单
5. 加入 Indie Hackers + Product Hunt / Show HN
6. 实体对齐（域名/包名归一化合并多源记录）
7. 每日摘要文案生成（模板化即可，暂不上 LLM）

## 7. 参考

- iTunes Search API 文档：https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/
- TrustMRR API 文档：https://trustmrr.com/docs/api
- Indie Hackers Products：https://www.indiehackers.com/products
- Baremetrics Open Startups：https://baremetrics.com/open-startups
- ROSS Index：https://runacap.com/ross-index/
- HN API：https://github.com/HackerNews/API
- openstartuplist.com、github.com/gabrielperales/awesome-open-startup（open startup 运动背景）
- 竞品参考：buildworthy.tech（AI 点子验证打分工具，事前验证，与我们的事后数据互补，注意名字避开它）
