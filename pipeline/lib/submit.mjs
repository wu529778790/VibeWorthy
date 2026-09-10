// 收录提交：把当天新增/变化的 URL 主动推给搜索引擎，缩短「页面做出来 → 被收录」的等待。
//
// 为什么要这一步：页面做得再好，不被收录就没有流量。sitemap 只是「请来抓」，
// 主动推送是「现在就来抓」——对新站尤其重要。
//
// - IndexNow（Bing / Yandex / DuckDuckGo 等共用协议，免费、无配额压力）：
//   协议要求站点根目录能访问到 /<key>.txt 且内容就是 key 本身。key 由管道首次运行时
//   随机生成并写进数据卷（随 data/ 提交入库、随 scp 同步上线），因此**不需要配任何 Secret**；
//   要固定 key 时可设 INDEXNOW_KEY。nginx 侧由 docker/nginx.conf 的 32 位十六进制 txt 规则暴露。
// - 百度站长平台「普通收录 → 主动推送」：需要 BAIDU_PUSH_TOKEN（站点 token，未配置则跳过）。
//   百度对新站有每日配额，所以只推最值得收录的前若干个 URL。
// - Google 没有推送接口，靠 sitemap + Search Console，此处不涉及。
//
// 安全阀：只在 CI（或显式 SEO_SUBMIT=1）时真正发起提交——本地跑管道不该去骚扰搜索引擎。
// 提交失败只影响收录速度，绝不影响数据产出。
import { randomBytes } from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SITE = (process.env.SITE_URL ?? "https://vibeworthy.shenzjd.com").replace(/\/+$/, "");
const HOST = new URL(SITE).host;
const KEY_RE = /^[0-9a-f]{32}$/;
// 百度主动推送有每日配额（新站通常 10–100 条/天），宁缺勿滥
const MAX_BAIDU = 20;
const MAX_INDEXNOW = 200;

// 取得（必要时生成）IndexNow 密钥文件：数据卷里的 <32位十六进制>.txt 就是密钥文件本身
export async function ensureIndexNowKey(dataRoot) {
  const fromEnv = (process.env.INDEXNOW_KEY ?? "").trim().toLowerCase();
  if (KEY_RE.test(fromEnv)) {
    await writeFile(join(dataRoot, `${fromEnv}.txt`), fromEnv);
    return fromEnv;
  }
  const files = await readdir(dataRoot).catch(() => []);
  for (const f of files) {
    const name = f.replace(/\.txt$/, "");
    if (f.endsWith(".txt") && KEY_RE.test(name)) return name;
  }
  const key = randomBytes(16).toString("hex");
  await writeFile(join(dataRoot, `${key}.txt`), key);
  return key;
}

export async function submitSearchEngines(dataRoot, urls) {
  const enabled = process.env.SEO_SUBMIT === "1" || process.env.CI === "true";
  if (!enabled) return { skipped: "非 CI 运行（要本地提交请设 SEO_SUBMIT=1）" };

  const list = [...new Set(urls)].filter((u) => u.startsWith(SITE)).slice(0, MAX_INDEXNOW);
  if (!list.length) return { skipped: "没有要提交的 URL" };

  const out = { count: list.length };
  const key = await ensureIndexNowKey(dataRoot);

  try {
    const res = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host: HOST, key, keyLocation: `${SITE}/${key}.txt`, urlList: list }),
      signal: AbortSignal.timeout(15000),
    });
    out.indexnow = res.status === 200 || res.status === 202 ? `${res.status} 已接受` : `HTTP ${res.status}`;
  } catch (err) {
    out.indexnow = `失败：${err.message}`;
  }

  const token = (process.env.BAIDU_PUSH_TOKEN ?? "").trim();
  if (token) {
    try {
      const res = await fetch(
        `http://data.zz.baidu.com/urls?site=${encodeURIComponent(SITE)}&token=${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: list.slice(0, MAX_BAIDU).join("\n"),
          signal: AbortSignal.timeout(15000),
        },
      );
      out.baidu = (await res.text()).slice(0, 160);
    } catch (err) {
      out.baidu = `失败：${err.message}`;
    }
  } else {
    out.baidu = "跳过（未配置 BAIDU_PUSH_TOKEN）";
  }

  return out;
}
