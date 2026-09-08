// VibeWorthy MCP server:把每日情报接到 Claude / ChatGPT 里用自然语言查。
// 零依赖;stdio 模式(Claude Desktop / Claude Code)与无状态 HTTP 模式(--http,ChatGPT connectors)二选一。
//
// 读控制(免费 Turso 额度有限):
//   · 工具数据一律优先读 data/ 下的静态 JSON(insights.json / arbitrage.json 等),零 DB 读;
//   · 仅 app_history / tip_channels 需要查库,结果按 key 缓存 6 小时;
//   · 每日 DB 读预算 DB_BUDGET 次,用尽后降级为"仅静态文件",第二天(UTC)自动恢复。
//
// stdio:  TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... node mcp/server.mjs
// HTTP:   node mcp/server.mjs --http 8787   (可选 MCP_TOKEN=... 校验 Bearer)
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { query, tursoEnabled } from "../pipeline/lib/turso.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");
const readJson = async (p) => {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
};

// —— 缓存 + DB 读预算 ——
const TTL = { file: 5 * 60_000, db: 6 * 3600_000 };
const cache = new Map(); // key -> {t, data}
const dayKey = () => new Date().toISOString().slice(0, 10);
let budget = { day: dayKey(), left: Number(process.env.MCP_DB_BUDGET ?? 100) };

function budgetSpend() {
  if (budget.day !== dayKey()) budget = { day: dayKey(), left: Number(process.env.MCP_DB_BUDGET ?? 100) };
  if (budget.left <= 0) return false;
  budget.left -= 1;
  return true;
}

async function cached(key, ttl, loader, { useDb = false } = {}) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttl) return hit.data;
  if (useDb && !budgetSpend()) return { _budget_exhausted: true };
  const data = await loader();
  cache.set(key, { t: Date.now(), data });
  return data;
}

const esc = (s) => String(s ?? "").replace(/\|/g, "\\|");
const mdMoney = (n) => (n == null ? "-" : `$${Math.round(n).toLocaleString("en-US")}`);

// —— 数据装载(全部走静态文件)——
async function latestDate() {
  const idx = await cached("index", TTL.file, () => readJson(join(DATA, "index.json")));
  return idx?.dates?.at(-1) ?? new Date().toISOString().slice(0, 10);
}

async function loadInsights() {
  return (await cached("insights", TTL.file, () => readJson(join(DATA, "insights.json")))) ?? { verdicts: {}, apps: [], web: [], arbitrage: [] };
}

// —— 工具实现 ——
async function toolTodaySignals(args) {
  const date = args?.date && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : await latestDate();
  const dir = join(DATA, date);
  const [ne, arb, hn, tm, ih, ph, tips, wx, dy, hw] = await Promise.all([
    cached(`ne:${date}`, TTL.file, () => readJson(join(dir, "new-entrants.json"))),
    cached(`arb:${date}`, TTL.file, () => readJson(join(dir, "arbitrage.json"))),
    cached(`hn:${date}`, TTL.file, () => readJson(join(dir, "show-hn.json"))),
    cached(`tm:${date}`, TTL.file, () => readJson(join(dir, "trustmrr.json"))),
    cached(`ih:${date}`, TTL.file, () => readJson(join(dir, "indiehackers.json"))),
    cached(`ph:${date}`, TTL.file, () => readJson(join(dir, "producthunt.json"))),
    cached(`tips:${date}`, TTL.file, () => readJson(join(dir, "tips.json"))),
    cached(`wx:${date}`, TTL.file, () => readJson(join(dir, "wxyx.json"))),
    cached(`dy:${date}`, TTL.file, () => readJson(join(dir, "wxyx-douyin.json"))),
    cached(`hw:${date}`, TTL.file, () => readJson(join(dir, "hotwords.json"))),
  ]);
  const ins = await loadInsights();
  const v = (k) => {
    const x = ins.verdicts?.[k];
    return x ? (x.v === "build" ? "★建议做" : x.v === "watch" ? "△观察" : "") : "";
  };
  const lines = [`# VibeWorthy 每日情报 · ${date}`, ""];
  const young = (ne?.young_deduped ?? []).filter((a) => a.tier !== "brand");
  const brandNew = young.filter((a) => a.brand_new);
  const fresh = young.filter((a) => !a.brand_new);
  lines.push(`## 🆕 新 App 冲榜(≤30 天,${brandNew.length} 款)`);
  for (const a of brandNew.slice(0, args?.limit ?? 15)) {
    lines.push(`- [${esc(a.name)}](${a.url ?? `https://apps.apple.com/${a.region}/app/id${a.id}`}) · ${a.region} ${a.chart} #${a.rank} · 上架 ${a.age_days} 天 ${v(`app:${a.id}`)}`);
  }
  lines.push("", `## 🔥 赚钱信号(31–90 天在榜,${fresh.length} 款)`);
  for (const a of fresh.slice(0, args?.limit ?? 15)) {
    lines.push(`- [${esc(a.name)}](${a.url ?? `https://apps.apple.com/${a.region}/app/id${a.id}`}) · ${a.region} ${a.chart} #${a.rank} · 上架 ${a.age_days} 天 ${v(`app:${a.id}`)}`);
  }
  const opps = (arb?.candidates ?? []).filter((r) => r.arbitrage_hint);
  lines.push("", `## 🌍 跨区搬运机会(${opps.length} 条)`);
  for (const r of opps.slice(0, args?.limit ?? 10)) {
    lines.push(`- [${esc(r.name)}](https://apps.apple.com/${r.source_region}/app/id${r.id}) · 可执行 ${r.score}/10 · ${esc(r.arbitrage_hint)} ${v(`arb:${r.id}`)}`);
  }
  const tms = [...(tm?.signals?.new_faces ?? []), ...(tm?.signals?.revenue_movers ?? [])];
  if (tms.length) {
    lines.push("", "## 💰 验证收入(TrustMRR)");
    for (const s of tms.slice(0, 10)) {
      lines.push(`- [${esc(s.name)}](${s.url}) · 近30天 ${mdMoney(s.revenue_last30d)}${s.revenue_delta != null ? ` · ${s.revenue_delta > 0 ? "+" : ""}${Math.round(s.revenue_delta * 100)}%` : ""} ${v(`web:trustmrr:${s.slug}`)}`);
    }
  }
  const ihf = ih?.signals?.new_faces ?? [];
  if (ihf.length) {
    lines.push("", "## 🌐 自报收入新面孔(Indie Hackers,未验证)");
    for (const s of ihf.slice(0, 8)) lines.push(`- [${esc(s.name)}](${s.url})${s.revenue_monthly != null ? ` · 自报 $${s.revenue_monthly}/mo` : ""}${s.tagline ? ` · ${esc(s.tagline)}` : ""}`);
  }
  if (hn?.items?.length) {
    lines.push("", "## 👀 Show HN(24h)");
    for (const h of hn.items.slice(0, 10)) lines.push(`- [${esc(h.name)}](${h.url ?? h.hn_url}) · ${h.points}分 ${v(`web:show_hn:${h.id}`)}`);
  }
  if (ph?.items?.length) {
    lines.push("", "## 🚀 Product Hunt(24h)");
    for (const p of ph.items.slice(0, 8)) lines.push(`- [${esc(p.name)}](${p.url})${p.tagline ? ` · ${esc(p.tagline)}` : ""}`);
  }
  const wxTop = wx?.bestsell ?? [];
  if (wxTop.length) {
    const deltaTxt = (g) => g.is_new ? "🆕新进榜" : (g.rank_delta ?? 0) > 0 ? `↑${g.rank_delta}` : (g.rank_delta ?? 0) < 0 ? `↓${-g.rank_delta}` : "—";
    lines.push("", `## 🎮 微信小游戏畅销榜(应用宝官方,收入排名代理)`);
    for (const g of wxTop.slice(0, args?.limit ?? 10)) {
      lines.push(`- #${g.rank} [${esc(g.name)}](${g.url}) · ${deltaTxt(g)}${g.developer ? ` · ${esc(g.developer)}` : ""} ${v(`web:wxyx:${g.pkg_name}`)}`);
    }
    const wxNew = (wx?.signals?.new_games_faces ?? []).slice(0, 5);
    if (wxNew.length) {
      lines.push("", "**新游榜新面孔**：" + wxNew.map((g) => `[${esc(g.name)}](${g.url})`).join("、"));
    }
  }
  if (hw?.game_related_count) {
    const gw = (hw.words ?? []).filter((w) => w.is_game_related).slice(0, 8);
    lines.push("", `## 🔍 抖音游戏热词(${hw.game_related_count} 条上榜,选题风向参考)`);
    for (const w of gw) lines.push(`- 热榜 #${w.rank} ${esc(w.word)} · 热度 ${w.hot_value}`);
  }
  if (dy && !dy.skipped) {
    lines.push("", `## 📱 抖音小游戏月榜(${dy.month},ADX 口径,经 GameLook 摘要)`);
    lines.push(`- Top10：${(dy.top10 ?? []).map((n, i) => `${i + 1}.${esc(n)}`).join(" ")} · [原文](${dy.article_url})`);
  }
  if (tips?.found?.length) {
    lines.push("", "## ☕ 打赏渠道(自愿付费 = 强需求信号)");
    for (const f of tips.found.slice(0, 10)) {
      lines.push(`- ${f.domain} · ${f.found.map((c) => `${c.platform}: ${c.url}`).join(" / ")}`);
    }
  }
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

async function toolOpportunityLeaders(args) {
  const ins = await loadInsights();
  const filter = args?.verdict ?? "all"; // build | watch | all
  const keep = (v) => filter === "all" || v === filter;
  const label = { build: "★ 建议做", watch: "△ 继续观察" };
  const lines = ["# VibeWorthy · 结论层机会榜", ""];
  const apps = ins.apps.filter((a) => keep(a.verdict)).slice(0, args?.limit ?? 10);
  lines.push(`## App(近 ${ins.window_days ?? 28} 天聚合)`);
  for (const a of apps) lines.push(`- [${esc(a.name)}](${a.url}) · ${label[a.verdict]} · 在榜 ${a.days} 天 · ${a.why}`);
  const web = ins.web.filter((a) => keep(a.verdict)).slice(0, args?.limit ?? 10);
  lines.push("", "## Web 产品");
  for (const a of web) lines.push(`- [${esc(a.name)}](${a.url}) · ${label[a.verdict]} · ${a.source} · ${a.why}`);
  const arb = ins.arbitrage.filter((a) => keep(a.verdict)).slice(0, args?.limit ?? 10);
  lines.push("", "## 搬运机会");
  for (const a of arb) lines.push(`- [${esc(a.name)}](${a.url}) · ${label[a.verdict]} · ${esc(a.hint ?? "")} · ${a.why}`);
  lines.push("", `> 结论规则:规模 + 持续性 + 趋势占两项以上 → 建议做;有势头但证据不足 → 观察;单日尖峰 → 仅记录。强信号 ≠ 保证,动手前需人工验证。`);
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

// 名字解析:优先走本地 app-index.json(管道每日生成,零 DB 读);索引缺失才回退库上 LIKE(预算内)。
async function resolveAppIds(q, limit) {
  const idx = await cached("app-index", TTL.file, () => readJson(join(DATA, "app-index.json")));
  if (idx?.apps?.length) {
    const ql = q.toLowerCase();
    const hits = ql.match(/^\d+$/)
      ? idx.apps.filter((a) => a.id === ql)
      : idx.apps.filter((a) => (a.name ?? "").toLowerCase().includes(ql));
    return hits.slice(0, limit).map((a) => ({ id: a.id, name: a.name, days: a.days, first_day: a.first_day, last_day: a.last_day }));
  }
  if (!tursoEnabled) return [];
  const rows = await cached(`resolve:${q.toLowerCase()}`, TTL.db, () =>
    query(
      `SELECT app_id, MAX(name) name, COUNT(DISTINCT day) days, MIN(day) first_day, MAX(day) last_day
       FROM app_signals WHERE name LIKE ? GROUP BY app_id ORDER BY days DESC LIMIT ?`,
      [`%${q}%`, limit],
    ), { useDb: true });
  return rows?._budget_exhausted ? null : (rows ?? []);
}

async function toolAppHistory(args) {
  const q = String(args?.query ?? "").trim();
  if (!q) return { content: [{ type: "text", text: "需要 query 参数(App 名称或 id)" }], isError: true };
  if (!tursoEnabled) return { content: [{ type: "text", text: "未配置数据库(TURSO_DATABASE_URL),历史查询不可用;请用 today_signals / opportunity_leaders。" }], isError: true };
  const hits = await resolveAppIds(q, Math.min(args?.limit ?? 5, 10));
  if (hits === null) return { content: [{ type: "text", text: "今日数据库读预算已用完(MCP_DB_BUDGET),请明天再试或改用静态工具。" }] };
  if (!hits.length) return { content: [{ type: "text", text: `没有找到「${q}」的在榜记录。` }] };
  // 一条 IN 查询拿全部轨迹(有 idx_appsig_app 索引,只读命中 App 的行,单次调用恒为 1 个读查询)
  const daily = await cached(`hist:${hits.map((h) => h.id).join(",")}`, TTL.db, () =>
    query(
      `SELECT app_id, day, region, chart, rank, age_days FROM app_signals
       WHERE app_id IN (${hits.map(() => "?").join(",")}) ORDER BY app_id, day, rank LIMIT 600`,
      hits.map((h) => h.id),
    ), { useDb: true });
  if (daily?._budget_exhausted) return { content: [{ type: "text", text: "今日数据库读预算已用完(MCP_DB_BUDGET),请明天再试或改用静态工具。" }] };
  const byApp = new Map(hits.map((h) => [h.id, h]));
  const lines = [`# 「${q}」的历史在榜轨迹`, ""];
  for (const h of hits) {
    lines.push(`## ${h.name}(id ${h.id})· 在榜 ${h.days} 天(${h.first_day} ~ ${h.last_day})`);
    const dayRanks = new Map();
    for (const d of daily ?? []) {
      if (String(d.app_id) !== String(h.id)) continue;
      dayRanks.set(d.day, [...(dayRanks.get(d.day) ?? []), `${d.region} ${d.chart} #${d.rank}`]);
    }
    for (const [day, ranks] of dayRanks) lines.push(`- ${day}: ${ranks.join(", ")}`);
  }
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

async function toolTipChannels(args) {
  let rows;
  if (tursoEnabled) {
    rows = await cached("tips:db", TTL.db, () => query("SELECT domain, platform, handle, first_seen, last_found FROM tip_platforms WHERE last_found IS NOT NULL ORDER BY first_seen DESC"), { useDb: true });
    if (rows?._budget_exhausted) rows = null;
  }
  if (!rows) {
    // 回退:聚合各日 tips.json(零 DB 读)
    const idx = await readJson(join(DATA, "index.json"));
    const dates = idx?.dates ?? [];
    rows = [];
    const seen = new Set();
    for (const d of dates.slice(-30).reverse()) {
      const tj = await readJson(join(DATA, d, "tips.json"));
      for (const f of tj?.found ?? []) {
        for (const ch of f.found ?? []) {
          const key = `${ch.platform}:${ch.handle}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rows.push({ domain: f.domain, platform: ch.platform, handle: ch.handle, first_seen: d, url: ch.url });
        }
      }
    }
  }
  if (!rows.length) return { content: [{ type: "text", text: "还没有发现带公开打赏渠道的站点(管道每天自动扫描新增条目)。" }] };
  const lines = ["# ☕ 带公开打赏渠道的站点", "", "> 不付费也能用、仍有人自愿掏钱 = 强需求信号。", ""];
  for (const r of rows.slice(0, args?.limit ?? 20)) {
    lines.push(`- ${r.domain} · ${r.platform}${r.handle ? `(${r.handle})` : ""} · 首见 ${r.first_seen}${r.url ? ` · ${r.url}` : ""}`);
  }
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

// —— 工具注册 ——
const TOOLS = [
  {
    name: "today_signals",
    description: "VibeWorthy 每日情报:新 App 冲榜、赚钱信号、跨区搬运机会、Show HN / TrustMRR / Indie Hackers / Product Hunt / 打赏渠道、微信小游戏畅销榜、抖音游戏热词。date 可选(YYYY-MM-DD)。",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD,默认最新一天" },
        limit: { type: "number", description: "每类最多显示条数,默认 10-15" },
      },
    },
    handler: toolTodaySignals,
  },
  {
    name: "opportunity_leaders",
    description: "结论层机会榜:按 Build/Watch 判定给出值得深入研究的产品(App + Web + 搬运机会),带一句话理由。",
    inputSchema: {
      type: "object",
      properties: {
        verdict: { type: "string", enum: ["build", "watch", "all"], description: "只要建议做 / 只要观察 / 全部,默认 all" },
        limit: { type: "number" },
      },
    },
    handler: toolOpportunityLeaders,
  },
  {
    name: "app_history",
    description: "查某个 App 的历史在榜轨迹(哪天进了哪个区的什么榜、第几名)。query 支持 App 名称模糊匹配或 App Store 数字 id。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "App 名称或 id" },
        limit: { type: "number", description: "最多返回几个匹配 App,默认 5" },
      },
      required: ["query"],
    },
    handler: toolAppHistory,
  },
  {
    name: "tip_channels",
    description: "已发现带公开打赏渠道(Buy Me a Coffee / Ko-fi / GitHub Sponsors)的站点——自愿付费是最强需求信号。",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    handler: toolTipChannels,
  },
];

// —— MCP 协议(JSON-RPC 2.0,换行分隔 / HTTP POST 均可)——
async function handleMessage(msg) {
  const { id, method, params } = msg ?? {};
  const reply = (result, error) => (id === undefined ? null : { jsonrpc: "2.0", id, ...(error ? { error } : { result }) });
  try {
    switch (method) {
      case "initialize":
        return reply({
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "vibeworthy", title: "VibeWorthy 情报", version: "0.1.0" },
        });
      case "notifications/initialized":
      case "notifications/cancelled":
        return null;
      case "ping":
        return reply({});
      case "tools/list":
        return reply({
          tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return reply(null, { code: -32602, message: `未知工具: ${params?.name}` });
        try {
          return reply(await tool.handler(params?.arguments ?? {}));
        } catch (err) {
          return reply({ content: [{ type: "text", text: `执行失败: ${err.message}` }], isError: true });
        }
      }
      default:
        return reply(null, { code: -32601, message: `未知方法: ${method}` });
    }
  } catch (err) {
    return reply(null, { code: -32603, message: err.message });
  }
}

function stdioMode() {
  process.stderr.write("[vibeworthy-mcp] stdio 模式启动\n");
  let buf = "";
  let pending = 0;
  let stdinEnded = false;
  const maybeExit = () => {
    if (stdinEnded && pending === 0) process.exit(0);
  };
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      pending += 1;
      handleMessage(msg)
        .then((out) => { if (out) process.stdout.write(JSON.stringify(out) + "\n"); })
        .catch(() => {})
        .finally(() => { pending -= 1; maybeExit(); });
    }
  });
  process.stdin.on("end", () => { stdinEnded = true; maybeExit(); });
}

function httpMode(port) {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/mcp")) {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    if (process.env.MCP_TOKEN) {
      const auth = req.headers.authorization ?? "";
      if (auth !== `Bearer ${process.env.MCP_TOKEN}`) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    let msg;
    try { msg = JSON.parse(body); } catch {
      res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "parse error" } }));
      return;
    }
    // 无状态模式:每个请求独立处理(不维护会话);通知无响应则回 202
    const out = await handleMessage(msg);
    if (!out) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
  });
  server.listen(port, () => process.stderr.write(`[vibeworthy-mcp] HTTP 模式 http://127.0.0.1:${port}/mcp${process.env.MCP_TOKEN ? "(Bearer 已启用)" : ""}\n`));
}

const httpIdx = process.argv.indexOf("--http");
if (httpIdx >= 0) httpMode(Number(process.argv[httpIdx + 1]) || 8787);
else stdioMode();
