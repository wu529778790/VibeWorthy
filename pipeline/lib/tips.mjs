// 管道 D · 打赏信号:扫描 Web 源条目指向的产品站,检测公开打赏/赞助渠道
// (Buy Me a Coffee / Ko-fi / GitHub Sponsors / GitHub FUNDING.yml)。
// 思路:不付费也能用的东西仍有人自愿掏钱,是最强的需求信号——且这类站点
// 往往是小工具/内容站/开源项目,对独立开发者最有参考价值。
//
// 读控制:域名级缓存(表 tip_platforms,14 天内查过的不重抓)+ 每日上限,
// 抓取只发生在管道内;无 DB 时回退 data/tip-platforms.json 本地缓存。
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { batch, query, tursoEnabled } from "./turso.mjs";

const readJson = async (p) => {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
};

const CACHE_DAYS = 14;      // 已检测域名多少天内不重查
const MAX_CHECKS = 20;      // 每日最多新抓多少个站(全局限速外的小额抓取)
const FETCH_TIMEOUT = 12_000;
const MAX_HTML = 300_000;   // 只读前 300KB,够拿到 <head>+页头 的赞助链接

const PATTERNS = [
  { platform: "buymeacoffee", re: /buymeacoffee\.com\/([A-Za-z0-9_]+)/i },
  { platform: "kofi", re: /ko-fi\.com\/([A-Za-z0-9_]+)/i },
  { platform: "github_sponsors", re: /github\.com\/sponsors\/([A-Za-z0-9_-]+)/i },
];
const GH_REPO = /github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i;

const hostnameOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return null; } };

async function fetchLimited(url, { maxBytes = MAX_HTML } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; VibeWorthyBot/0.1; +https://vibeworthy.shenzjd.com)" },
      redirect: "follow",
    });
    if (!res.ok) return null;
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
      if (total >= maxBytes) { reader.cancel().catch(() => {}); break; }
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 从一个产品页 HTML 里检测打赏渠道
export function detectInHtml(html) {
  const found = [];
  for (const { platform, re } of PATTERNS) {
    const m = html.match(re);
    if (m) found.push({ platform, handle: m[1], url: `https://${platform === "kofi" ? "ko-fi.com" : platform === "buymeacoffee" ? "buymeacoffee.com" : "github.com/sponsors"}/${m[1]}` });
  }
  return found;
}

// GitHub 仓库 → FUNDING.yml(开源项目最常见的打赏入口)
export async function detectGithubRepo(repoUrl) {
  const m = repoUrl.match(GH_REPO);
  if (!m) return [];
  const [, owner, repo] = m;
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/.github/FUNDING.yml`;
  const text = await fetchLimited(raw, { maxBytes: 20_000 });
  if (!text) return [];
  const found = [];
  const map = { buy_me_a_coffee: "buymeacoffee", ko_fi: "kofi", github: "github_sponsors" };
  for (const [key, platform] of Object.entries(map)) {
    const m2 = text.match(new RegExp(`^${key}:\\s*"?([A-Za-z0-9_-]+)`, "m"));
    if (m2) found.push({ platform, handle: m2[1], url: platform === "kofi" ? `https://ko-fi.com/${m2[1]}` : platform === "buymeacoffee" ? `https://buymeacoffee.com/${m2[1]}` : `https://github.com/sponsors/${m2[1]}` });
  }
  return found;
}

async function loadCheckedDomains() {
  // 本地缓存文件优先(每次运行都会写,随仓库归档):零 DB 读;缺失时才回退查库
  const local = await readJson(join("data", "tip-platforms.json"));
  if (local) return local;
  if (tursoEnabled) {
    try {
      const rows = await query("SELECT domain, last_checked FROM tip_platforms");
      return Object.fromEntries(rows.map((r) => [r.domain, r.last_checked]));
    } catch (err) {
      console.error(`  tips: 读缓存失败(${err.message}),视为空缓存`);
    }
  }
  return {};
}

async function persistChecked(results) {
  const today = new Date().toISOString().slice(0, 10);
  if (tursoEnabled) {
    try {
      await batch(results.map((r) => ({
        sql: `INSERT INTO tip_platforms(domain, platform, handle, first_seen, last_checked, last_found, note)
              VALUES (?,?,?,?,?,?,?)
              ON CONFLICT(domain) DO UPDATE SET platform=excluded.platform, handle=excluded.handle,
                last_checked=excluded.last_checked, last_found=COALESCE(excluded.last_found, tip_platforms.last_found), note=excluded.note`,
        args: [r.domain, r.found.length ? r.found[0].platform : null, r.found[0]?.handle ?? null, today, today,
          r.found.length ? today : null, r.error ?? null],
      })));
    } catch (err) {
      console.error(`  tips: 写库失败(${err.message}),仅存本地`);
    }
  }
  // 本地缓存永远写一份(data/tip-platforms.json,随仓库归档,DB 只是加速层)
  const cache = await readJson(join("data", "tip-platforms.json")) ?? {};
  for (const r of results) {
    cache[r.domain] = today;
  }
  await writeFile(join("data", "tip-platforms.json"), JSON.stringify(cache, null, 1));
}

export async function runTips(dataRoot, today) {
  const dir = join(dataRoot, today);
  const candidates = []; // {domain, url, source}
  const push = (url, source) => {
    if (!url || !/^https?:\/\//.test(url)) return;
    const host = hostnameOf(url);
    if (!host) return;
    // 平台页本身不是产品站,跳过
    if (/^(indiehackers\.com|news\.ycombinator\.com|producthunt\.com|www\.producthunt\.com|trustmrr\.com|github\.com)$/.test(host) && !url.includes("github.com") ) return;
    if (!candidates.some((c) => c.domain === host)) candidates.push({ domain: host, url, source });
  };
  const hn = await readJson(join(dir, "show-hn.json"));
  for (const h of hn?.items ?? []) if (h.url && h.url !== h.hn_url) push(h.url, "show_hn");
  const tm = await readJson(join(dir, "trustmrr.json"));
  for (const s of tm?.digest ?? []) if (s.website) push(s.website, "trustmrr");
  for (const s of [...(tm?.signals?.new_faces ?? []), ...(tm?.signals?.revenue_movers ?? [])]) if (s.website) push(s.website, "trustmrr");

  const checked = await loadCheckedDomains();
  const cutoff = new Date(Date.now() - CACHE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const toCheck = candidates
    .filter((c) => !checked[c.domain] || checked[c.domain] < cutoff)
    .slice(0, MAX_CHECKS);

  const found = [];
  const checkedRecs = [];
  for (const c of toCheck) {
    const html = await fetchLimited(c.url);
    let hits = html ? detectInHtml(html) : [];
    if (!hits.length && /github\.com/.test(c.url)) hits = await detectGithubRepo(c.url);
    const rec = { domain: c.domain, url: c.url, source: c.source, found: hits, error: html === null ? "fetch_failed" : null };
    checkedRecs.push(rec);
    if (hits.length) found.push(rec);
    // 抓取间隔 1.5s,礼貌限速
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (checkedRecs.length) await persistChecked(checkedRecs);

  // 打赏信号也并入当日 web 信号流(insights 判定会给出 watch 结论)
  const tipsJson = {
    checked_at: today, candidates: candidates.length, checked: toCheck.length, found,
    errors: checkedRecs.filter((r) => r.error).length,
  };
  await writeFile(join(dir, "tips.json"), JSON.stringify(tipsJson, null, 1));
  return { candidates: candidates.length, checked: toCheck.length, found: found.length, errors: tipsJson.errors };
}
