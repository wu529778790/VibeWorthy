// Indie Hackers Products 源（Web 半边补充，出海线）：SSR 目录页，无需登录即可见产品名/一句话/自报收入。
// 只抓公开页、每天 1 次请求（brief 约束 5.3）；收入为 self-reported，只入「自报」档，不入「验证」。
// 注 1：列表按 recently-added 取第一页（18 条），与昨日 diff 得「新面孔」；站内 page 参数不分页（JS 加载），不做翻页。
// 注 2：highest-revenue 排序全是自报玩笑数字（实测 $10 quadrillion），不可用；Baremetrics（MRR 由 JS 填充）与
//       ROSS Index（表格 JS 渲染、季度更新）同样无法无依赖抓取，暂不接。
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const LIST_URL = "https://www.indiehackers.com/products?sorting=recently-added";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 VibeWorthyBot/0.1 (validation run)";

const decodeEntities = (s) => String(s ?? "")
  .replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">")
  .replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&nbsp;", " ");

async function fetchHtml(url, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (res.status === 429 || res.status >= 500) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 15_000)); continue; }
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } catch (err) {
      if (attempt < retries) { await new Promise((r) => setTimeout(r, 10_000)); continue; }
      throw err;
    }
  }
}

// 产品卡是稳定的 BEM 类名 SSR HTML：product-card__link / __name / __tagline / __revenue-number
function parseCards(html) {
  const chunks = html.split('class="product-card__link"').slice(1);
  const out = [];
  for (const chunk of chunks) {
    const slug = chunk.match(/href="\/product\/([^"?]+)/)?.[1] ?? null;
    const name = chunk.match(/product-card__name">([^<]+)</)?.[1] ?? null;
    const tagline = chunk.match(/product-card__tagline">([\s\S]*?)<\/span>/)?.[1] ?? null;
    const rev = chunk.match(/product-card__revenue-number">\$([0-9,]+)/)?.[1] ?? null;
    if (!slug || !name) continue;
    out.push({
      slug,
      name: decodeEntities(name).trim(),
      tagline: tagline ? decodeEntities(tagline).trim() : null,
      revenue_monthly: rev ? Number(rev.replaceAll(",", "")) : null,
      verification: "self-reported", // brief 2c：如实事求是档
      url: `https://www.indiehackers.com/product/${slug}`,
    });
  }
  return out;
}

async function findPrevSnapshot(dataRoot, today) {
  const dirs = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name) && d.name < today)
    .map((d) => d.name)
    .sort();
  for (const dir of dirs.reverse()) {
    try { return JSON.parse(await readFile(join(dataRoot, dir, "indiehackers.json"), "utf8")); }
    catch { /* 该日无快照则继续回溯 */ }
  }
  return null;
}

export async function runIndieHackers(dataRoot, today) {
  const latest = parseCards(await fetchHtml(LIST_URL));
  if (!latest.length) throw new Error("Indie Hackers 解析到 0 条产品（页面结构可能变了）");

  const prev = await findPrevSnapshot(dataRoot, today);
  const prevSlugs = new Set((prev?.latest ?? []).map((s) => s.slug));
  const newFaces = latest.filter((s) => !prevSlugs.has(s.slug)).map((s) => ({ ...s, signal: "new_in_listing" }));

  const payload = {
    fetched_at: new Date().toISOString(),
    compared_against: prev?.fetched_at ?? null,
    verification: "self-reported",
    latest,
    signals: { new_faces: newFaces },
  };
  await writeFile(join(dataRoot, today, "indiehackers.json"), JSON.stringify(payload, null, 1));
  return { new_faces: newFaces, latest_count: latest.length, compared_against: payload.compared_against };
}
