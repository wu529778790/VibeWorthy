// 抖音小游戏月度榜源（管道 E，月更）：抖音无官方公开收入榜，唯一稳定公开渠道是
// ADX（DataEye）每月初经 GameLook 发布的《X月抖音小游戏畅销榜 Top 100》月度文章。
// 完整 Top100 是图片，只解析正文文字里的 Top10；摘要引用 + 链回原文
// （GameLook 标注禁止转载，与 TrustMRR 同款摘要式做法）。同一数据月份已抓过则跳过。
// 注：GameLook 的 HTTPS 部分网络环境会 TLS 重置，自动回落 HTTP。
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SEARCH_URL = "https://www.gamelook.com.cn/?s=" + encodeURIComponent("抖音小游戏畅销榜");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 VibeWorthyBot/0.1 (validation run)";

// https 失败（TLS 重置等网络层错误）自动回落 http
async function fetchHtml(url, { retries = 2 } = {}) {
  const tryOnce = async (u) => {
    const res = await fetch(u, { headers: { "User-Agent": UA } });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${u}`);
    return res.text();
  };
  for (let attempt = 0; ; attempt++) {
    try {
      return await tryOnce(url);
    } catch (err) {
      if (url.startsWith("https://")) {
        try { return await tryOnce(url.replace("https://", "http://")); }
        catch { /* 回落也失败则走重试 */ }
      }
      const retriable = err.message.startsWith("HTTP 429") || err.message.startsWith("HTTP 5");
      if (attempt < retries && retriable) { await new Promise((r) => setTimeout(r, 15_000)); continue; }
      throw err;
    }
  }
}

const stripTags = (s) => s.replace(/<[^>]+>/g, " ");
const decodeEntities = (s) => String(s ?? "")
  .replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">")
  .replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&nbsp;", " ");

// 从 WordPress 搜索结果页找最新的《X月抖音小游戏畅销榜 Top 100》月度文章（h2 标题结构）
function findArticle(html) {
  const re = /<h2[^>]*>\s*<a[^>]+href="(https?:\/\/www\.gamelook\.com\.cn\/(\d{4})\/(\d{2})\/\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(re)) {
    const title = decodeEntities(stripTags(m[4])).replace(/\s+/g, " ").trim();
    const tm = title.match(/(\d{1,2})月抖音小游戏畅销榜Top\s*100/i);
    if (!tm) continue;
    // 文章报上月数据（如 09 月发布「8月榜」）；标题月份 > URL 月份+1 时说明跨年（12月榜在 1 月发）
    let year = Number(m[2]);
    if (Number(tm[1]) > Number(m[3]) + 1) year -= 1;
    const month = `${year}-${String(tm[1]).padStart(2, "0")}`;
    return { url: m[1], title, month };
  }
  throw new Error("GameLook 搜索未找到《X月抖音小游戏畅销榜 Top 100》月度文章");
}

// 正文文字里的 Top10：GameLook 惯用「前十名依次是:《A》、《B》…」句式
function parseTop10(html) {
  const text = decodeEntities(stripTags(html)).replace(/\s+/g, " ");
  const m = text.match(/前十名依次是[:：]([\s\S]{0,300}?)(?:[。；]|$)/);
  if (!m) return [];
  return [...m[1].matchAll(/《([^》]+)》/g)].map((x) => x[1]).slice(0, 10);
}

async function findSnapshotByMonth(dataRoot, month) {
  const dirs = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort();
  for (const dir of dirs.reverse()) {
    try {
      const j = JSON.parse(await readFile(join(dataRoot, dir, "wxyx-douyin.json"), "utf8"));
      if (j.month === month) return j;
    } catch { /* 该日无文件继续 */ }
  }
  return null;
}

// 月更快照只落在当月某一天：前端按「当天目录」取 wxyx-douyin.json 会 404。
// 在 data 根目录镜像一份最新快照，前端只读根目录这一份（与 index.json / insights.json 同模式）。
export async function syncDouyinMonthFile(dataRoot) {
  const dirs = (await readdir(dataRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort();
  for (const dir of dirs.reverse()) {
    try {
      const j = JSON.parse(await readFile(join(dataRoot, dir, "wxyx-douyin.json"), "utf8"));
      // snapshot_date：快照首次落盘所在的日期目录。前端据此判断"该日期是否已有这份月榜"，
      // 翻看更早日期时不会显示出当时尚未抓取的数据。
      await writeFile(join(dataRoot, "douyin-month.json"), JSON.stringify({ ...j, snapshot_date: dir }, null, 1));
      return j.month;
    } catch { /* 该日无文件继续回溯 */ }
  }
  return null;
}

// 月更源容错：当天抓取失败时看镜像快照是否仍新鲜（maxAgeDays 天内抓到过）。
// 板块前端读的是 data/douyin-month.json 这份镜像，快照新鲜 = 板块有数据，
// 抓取失败只是"没能检查更新"，不该当源故障报（否则前端天天误挂横幅）。
export async function freshDouyinSnapshot(dataRoot, today, maxAgeDays = 45) {
  try {
    const j = JSON.parse(await readFile(join(dataRoot, "douyin-month.json"), "utf8"));
    const age = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${j.snapshot_date}T00:00:00Z`)) / 86_400_000;
    if (Number.isFinite(age) && age >= 0 && age <= maxAgeDays) return j.snapshot_date;
  } catch { /* 无镜像或解析失败 */ }
  return null;
}

export async function runWxyxDouyin(dataRoot, today) {
  const searchHtml = await fetchHtml(SEARCH_URL);
  const article = findArticle(searchHtml);
  // 同一数据月份已抓过 → 跳过（月更源，避免每天重复请求与重复入库）
  if (await findSnapshotByMonth(dataRoot, article.month)) {
    return { skipped: true, reason: `数据月份 ${article.month} 快照已存在（最新月度文：${article.title}）` };
  }

  const articleHtml = await fetchHtml(article.url);
  const top10 = parseTop10(articleHtml);
  if (!top10.length) throw new Error("GameLook 文章未解析出 Top10（句式可能变了）");

  const payload = {
    fetched_at: new Date().toISOString(),
    month: article.month, // 数据所属月份（文章报上月），跨月去重以此为准
    source: "adx-via-gamelook", // ADX（DataEye）数据，经 GameLook 月度文章发布
    caliber: "revenue-rank-proxy", // 收入排名代理，月度快照（估算档）
    article_url: article.url,
    article_title: article.title,
    top10,
    attribution: "数据来源 ADX，经 GameLook《" + article.title + "》摘要引用",
  };
  await writeFile(join(dataRoot, today, "wxyx-douyin.json"), JSON.stringify(payload, null, 1));
  return { skipped: false, month: article.month, top10, article_url: article.url, article_title: article.title };
}
