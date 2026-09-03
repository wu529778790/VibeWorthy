// TrustMRR 源（管道 B 的 Web 半边）：Stripe/RevenueCat 等验证过的真实收入，Web 端质量最好的来源。
// ⚠️ AUP 红线（https://trustmrr.com/terms#api-acceptable-use）：禁止全量镜像/批量转载/公开 SEO 页。
// 因此这里只做「每日小快照 + 与昨日 diff」的摘要式聚合：3 个精选切片共 ~5 次请求（标准 key 10 req/min），
// 落盘字段保持最小集，条目一律链接回 trustmrr.com 原页。
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const BASE = "https://trustmrr.com/api/v1";

class AuthError extends Error {}
// 响应里收入为美元；筛选参数（minRevenue 等）为美分（文档口径），常量按各自单位书写
const GROWTH_MIN_REVENUE_CENTS = 100_000; // 高增长切片：近30天收入 ≥ $1000，过滤空壳
const MOVER_DELTA = 0.2;                  // 收入变动切片：环比 |Δ| ≥ 20% 视为显著

async function fetchJson(url, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${process.env.TRUSTMRR_API_KEY}`,
          "User-Agent": "VibeWorthyBot/0.1 (validation run)",
        },
      });
      if (res.status === 401 || res.status === 403) throw new Error(`TrustMRR 认证/权限失败（HTTP ${res.status}）`);
      if (res.status === 429) {
        const resetAt = Number(res.headers.get("x-ratelimit-reset")) * 1000;
        const wait = Number.isFinite(resetAt) ? Math.max(resetAt - Date.now(), 5_000) : 61_000;
        if (attempt < retries) { await new Promise((r) => setTimeout(r, wait)); continue; }
        throw new Error(`TrustMRR 限速（429）`);
      }
      if (res.status >= 500) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 15_000)); continue; }
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.json();
    } catch (err) {
      if (attempt < retries && !(err instanceof AuthError)) { await new Promise((r) => setTimeout(r, 10_000)); continue; }
      throw err;
    }
  }
}
// 只保留摘要必需字段（AUP：不做全量转载）
const slim = (s) => ({
  slug: s.slug,
  name: s.name ?? s.slug,
  description: s.description ?? null,
  website: s.website ?? null,
  url: s.url ?? `https://trustmrr.com/startup/${s.slug}`, // 一律链回原站（署名要求）
  category: s.category ?? null,
  is_mobile_app: s.isMobileApp ?? null, // 供后续与 App Store 实体对齐
  revenue_last30d: s.revenue?.last30Days ?? null,
  mrr: s.revenue?.mrr ?? null,
  growth30d: s.growth30d ?? null,
  on_sale: s.onSale ?? false,
  asking_price: s.askingPrice ?? null,
});

async function fetchSlice(query) {
  const j = await fetchJson(`${BASE}/startups?${query}`);
  return (j?.data ?? []).map(slim);
}

async function findPrevSnapshot(dataRoot, today) {
  const dirs = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name) && d.name < today)
    .map((d) => d.name)
    .sort();
  for (const dir of dirs.reverse()) {
    try { return JSON.parse(await readFile(join(dataRoot, dir, "trustmrr.json"), "utf8")); }
    catch { /* 该日无快照则继续回溯 */ }
  }
  return null;
}

const bySlug = (list) => new Map(list.map((s) => [s.slug, s]));
const delta = (prev, cur) =>
  prev != null && cur != null && prev > 0 ? (cur - prev) / prev : null;

export async function runTrustMrr(dataRoot, today) {
  if (!process.env.TRUSTMRR_API_KEY) throw new Error("缺少 TRUSTMRR_API_KEY（GitHub Secrets 或环境变量）");

  // 每日 4 个请求，间隔 7s 保证落在 10 req/min 窗口内
  const slices = {};
  {
    let req = 0;
    const gap = async () => { if (req++ > 0) await new Promise((r) => setTimeout(r, 7_000)); };
    await gap(); slices.newly_listed = await fetchSlice("onSale=true&sort=listed-desc&limit=10");
    await gap(); slices.top_growth = await fetchSlice(`sort=growth-desc&minRevenue=${GROWTH_MIN_REVENUE_CENTS}&limit=10`);
    await gap(); slices.top_revenue = await fetchSlice("sort=revenue-desc&limit=10");
    await gap(); slices.recently_listed_all = await fetchSlice("sort=listed-desc&limit=10");
  }

  // 与上一快照 diff：新面孔 + 收入显著变动
  const prev = await findPrevSnapshot(dataRoot, today);
  const prevBySlug = prev ? bySlug(prev.digest) : new Map();
  const seen = new Set();
  const newFaces = [];
  const movers = [];
  for (const [, list] of Object.entries(slices)) {
    for (const s of list) {
      if (seen.has(s.slug)) continue;
      seen.add(s.slug);
      const p = prevBySlug.get(s.slug);
      if (!p) {
        newFaces.push({ ...s, signal: "new_in_digest", prev_revenue_last30d: null });
      } else {
        const d = delta(p.revenue_last30d, s.revenue_last30d);
        if (d != null && Math.abs(d) >= MOVER_DELTA) {
          movers.push({ ...s, signal: "revenue_moved", prev_revenue_last30d: p.revenue_last30d, revenue_delta: d });
        }
      }
    }
  }

  const digest = [...seen].map((slug) => {
    for (const list of Object.values(slices)) {
      const hit = list.find((s) => s.slug === slug);
      if (hit) return hit;
    }
  });
  const payload = {
    fetched_at: new Date().toISOString(),
    compared_against: prev?.fetched_at ?? null,
    verification_source: "stripe-or-payment-provider", // brief 2c：TrustMRR 收入经验证
    digest, // 当日摘要（约 ≤40 条），diff 的基线
    slices,
    signals: { new_faces: newFaces, revenue_movers: movers.sort((a, b) => Math.abs(b.revenue_delta) - Math.abs(a.revenue_delta)) },
  };
  await writeFile(join(dataRoot, today, "trustmrr.json"), JSON.stringify(payload, null, 1));
  return {
    new_faces: newFaces,
    revenue_movers: movers,
    digest_count: digest.length,
    compared_against: payload.compared_against,
  };
}
