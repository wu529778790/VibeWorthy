// Turso(libSQL)HTTP v2 客户端:零依赖,走 POST /v2/pipeline。
// 免费额度按行读计费,读操作必须省着用——本模块只提供执行能力,读写策略由调用方控制:
//   · 写入一律 upsert(INSERT ... ON CONFLICT),幂等,不需要先读再写;
//   · 读取只在每日管道末尾的聚合(一次 pipeline 批量请求)和 MCP 的缓存未命中时发生;
//   · 前端永远不碰数据库(页面只读静态 JSON)。
const url = process.env.TURSO_DATABASE_URL?.replace(/\/+$/, "").replace(/^libsql:\/\//, "https://");
const token = process.env.TURSO_AUTH_TOKEN;

export const tursoEnabled = Boolean(url && token);

let reqSeq = 0;

async function post(body, attempt = 0) {
  let res;
  try {
    res = await fetch(`${url}/v2/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    // 瞬时网络错误(TLS/连接重置)也重试;写入全是 upsert,重试安全
    if (attempt < 2) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      return post(body, attempt + 1);
    }
    throw err;
  }
  if (res.status === 429 || res.status >= 500) {
    if (attempt < 2) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      return post(body, attempt + 1);
    }
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Turso HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

function parseResp(json) {
  const results = (json.results ?? []).map((r) => {
    if (r.type === "error") throw new Error(`Turso 执行错误: ${r.error?.message ?? JSON.stringify(r.error)}`);
    const result = r.response?.result ?? {};
    const cols = (result.cols ?? []).map((c) => c?.name ?? c);
    // Turso 返回的值是 {type, value} 包装,且整型/浮点以字符串承载 → 统一解包并转数值
    const rows = (result.rows ?? []).map((row) =>
      Object.fromEntries(cols.map((c, i) => {
        const cell = row[i];
        let v;
        if (cell == null || cell?.type === "null") v = null;
        else if (cell?.type === "integer" || cell?.type === "float") v = Number(cell.value);
        else if (cell && typeof cell === "object" && "value" in cell) v = cell.value;
        else v = cell;
        return [c ?? `c${i}`, v];
      })),
    );
    return { rows, rowsWritten: result.affected_row_count ?? 0 };
  });
  return results;
}

// 执行一条语句,返回 rows(对象数组)
export async function query(sql, args = []) {
  const json = await post({ requests: [{ type: "execute", stmt: { sql, args: args.map(toArg) } }] });
  return parseResp(json)[0].rows;
}

// 批量执行(一次 HTTP 往返)。statements: [{sql, args}]
export async function batch(statements) {
  if (!statements.length) return [];
  const json = await post({
    requests: statements.map((s) => ({ type: "execute", stmt: { sql: s.sql, args: (s.args ?? []).map(toArg) } })),
  });
  return parseResp(json);
}

function toArg(v) {
  // hrana JSON 编码:整型/浮点以字符串承载(避免 JS 精度丢失),null 用 {"type":"null"}
  if (v == null) return { type: "null", value: null };
  if (typeof v === "number") {
    return Number.isInteger(v) ? { type: "integer", value: String(v) } : { type: "float", value: v };
  }
  if (typeof v === "boolean") return { type: "integer", value: v ? "1" : "0" };
  return { type: "text", value: String(v) };
}

export const SCHEMA_SQL = [
  // 每日榜单全量快照(8 区 × 畅销/付费/免费)——"上架 60 天内冲进过付费榜前 100"这类纵向查询的数据底座
  `CREATE TABLE IF NOT EXISTS chart_entries (
    day TEXT NOT NULL, region TEXT NOT NULL, chart TEXT NOT NULL, rank INTEGER NOT NULL,
    app_id TEXT NOT NULL, bundle_id TEXT, name TEXT, developer TEXT, category TEXT,
    release_date TEXT, age_days INTEGER, is_game INTEGER, is_indie INTEGER, tier TEXT,
    PRIMARY KEY (day, region, chart, rank)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chart_app ON chart_entries(app_id, day)`,
  `CREATE INDEX IF NOT EXISTS idx_chart_age ON chart_entries(day, age_days)`,
  // 管道 A/B 的信号名单(年轻 App 去重名单 + 榜单新面孔),每天每 App 一行
  `CREATE TABLE IF NOT EXISTS app_signals (
    day TEXT NOT NULL, app_id TEXT NOT NULL,
    name TEXT, developer TEXT, category TEXT, region TEXT, chart TEXT, rank INTEGER,
    region_count INTEGER, age_days INTEGER, release_date TEXT,
    brand_new INTEGER, freshly_verified INTEGER, is_game INTEGER, is_indie INTEGER, tier TEXT,
    PRIMARY KEY (day, app_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_appsig_age ON app_signals(day, age_days)`,
  // MCP 按 app_id 查历史轨迹用(否则只能全表扫描,PK 的 app_id 在第二列用不上)
  `CREATE INDEX IF NOT EXISTS idx_appsig_app ON app_signals(app_id, day)`,
  // Web 信号(HN / TrustMRR / Indie Hackers / Product Hunt / 打赏),每天每条目一行 → 收入/热度天然成时间序列
  `CREATE TABLE IF NOT EXISTS web_signals (
    source TEXT NOT NULL, external_id TEXT NOT NULL, day TEXT NOT NULL,
    kind TEXT, name TEXT, url TEXT, tagline TEXT, category TEXT, author TEXT,
    points INTEGER, comments INTEGER, revenue REAL, revenue_prev REAL, revenue_delta REAL,
    on_sale INTEGER, growth30d REAL, meta TEXT,
    PRIMARY KEY (source, external_id, day)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_websig_day ON web_signals(day)`,
  `CREATE INDEX IF NOT EXISTS idx_websig_name ON web_signals(source, name)`,
  // 搬运机会(命中 arbitrage_hint 的候选),每天每 App 一行
  `CREATE TABLE IF NOT EXISTS arbitrage (
    day TEXT NOT NULL, app_id TEXT NOT NULL,
    name TEXT, developer TEXT, category TEXT, direction TEXT, source_region TEXT,
    score INTEGER, age_days INTEGER, is_game INTEGER, is_indie INTEGER,
    evidence TEXT, hint TEXT, missing TEXT,
    PRIMARY KEY (day, app_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_arb_day ON arbitrage(day)`,
  // 打赏/赞助渠道登记表(域名级缓存:14 天内查过的站点不再重复抓)
  `CREATE TABLE IF NOT EXISTS tip_platforms (
    domain TEXT PRIMARY KEY, platform TEXT, handle TEXT,
    first_seen TEXT, last_checked TEXT, last_found TEXT, note TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT)`,
];

export async function ensureSchema() {
  await batch(SCHEMA_SQL.map((sql) => ({ sql })));
}
