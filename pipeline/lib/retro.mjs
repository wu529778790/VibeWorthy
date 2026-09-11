// 判定回看：结论层自己的成绩单。
// 每天的判定随 data/<日期>/verdicts.json 不可变落盘（run-all 在 buildInsights 之后写）；
// 这里拿 minAgeDays–maxAgeDays 天前的快照，对照当前结论层，统计：
//   · 当时判 build/watch 的条目，现在还在结论层里吗（held），还是已经掉队（gone）？
// "build 判定后从结论层消失"是判定规则最直接的证伪信号——命中率要被记账，规则才谈得上校准。
// 产出 data/retro.json；失败由调用方兜底，不影响任何其他产出。
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const readJson = async (p) => {
  try { return JSON.parse(await readUtf8(p)); } catch { return null; }
};
const readUtf8 = (p) => readFile(p, "utf8");

const daysAgo = (today, n) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

// 三类判定在当前结论层里各自的集合，用于判断"还在吗"
function currentIndexes(insights) {
  const apps = new Map((insights.apps ?? []).map((a) => [String(a.id), a]));
  const arb = new Map((insights.arbitrage ?? []).map((a) => [String(a.id), a]));
  const web = new Map((insights.web ?? []).map((a) => [`${a.source}:${a.external_id}`, a]));
  return { apps, arb, web, verdicts: insights.verdicts ?? {} };
}

// 当前还在吗 + 现在的判定/证据。列表本身有截断（insights 各板块 slice 50/40），
// "不在列表"对 build 判定意味着两种可能：真掉队，或被更强的挤出版面——
// 前者要修正规则，后者是名单分层的正常代价。报告里统称"掉队"，规则校准时人工分辨。
function lookup(key, idx) {
  const [kind, ...rest] = key.split(":");
  if (kind === "app") return { now: idx.apps.get(rest.join(":")) };
  if (kind === "arb") return { now: idx.arb.get(rest.join(":")) };
  if (kind === "web") return { now: idx.web.get(rest.join(":")) };
  return { now: null };
}

// 当前结论层：优先用调用方传入的对象；但它可能只有数量（buildInsights 的返回值
// 里 apps/web/arbitrage 是 count 不是列表），此时从磁盘读 insights.json（完整列表 + verdicts）
async function currentInsights(dataRoot, insights) {
  if (insights && Array.isArray(insights.apps) && Array.isArray(insights.web) && Array.isArray(insights.arbitrage)) {
    return insights;
  }
  const disk = await readJson(join(dataRoot, "insights.json"));
  if (!disk) throw new Error("读不到 data/insights.json，无法做判定回看");
  return disk;
}

export async function runRetro(dataRoot, today, insights, { minAgeDays = 14, maxAgeDays = 27 } = {}) {
  const src = await currentInsights(dataRoot, insights);
  const idx = currentIndexes(src);
  // 日期清单优先读 index.json，缺失时兜底扫目录（与 insights.mjs 的回退策略一致）
  const index = await readJson(join(dataRoot, "index.json"));
  const allDates = index?.dates ?? (await readdir(dataRoot, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name)).map((e) => e.name).sort();
  const dates = allDates.filter((d) => {
    const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86400000);
    return age >= minAgeDays && age <= maxAgeDays;
  });

  const entries = [];
  const summary = { snapshots: dates.length, build_total: 0, build_held: 0, build_lost: 0, watch_total: 0, watch_held: 0, watch_lost: 0 };
  for (const day of dates) {
    const snap = await readJson(join(dataRoot, day, "verdicts.json"));
    if (!snap?.verdicts) continue;
    for (const [key, v] of Object.entries(snap.verdicts)) {
      if (v?.v !== "build" && v?.v !== "watch") continue;
      const { now } = lookup(key, idx);
      const cur = now ? idx.verdicts[key] : null;
      const held = Boolean(cur && (cur.v === "build" || cur.v === "watch"));
      if (v.v === "build") { summary.build_total += 1; held ? summary.build_held += 1 : summary.build_lost += 1; }
      else { summary.watch_total += 1; held ? summary.watch_held += 1 : summary.watch_lost += 1; }
      entries.push({
        key, judged_on: day, then: { v: v.v, why: v.why ?? null },
        now: held ? { v: cur.v, why: cur.why ?? null } : { v: "gone", why: null },
      });
    }
  }
  // 掉队的排前面（最有校准价值），再按判定时间新→旧
  entries.sort((a, b) =>
    (a.now.v === "gone" ? 0 : 1) - (b.now.v === "gone" ? 0 : 1)
    || b.judged_on.localeCompare(a.judged_on));

  const out = {
    generated_at: new Date().toISOString(),
    as_of: today,
    window: { min: minAgeDays, max: maxAgeDays },
    summary,
    entries: entries.slice(0, 200),
  };
  await writeFile(join(dataRoot, "retro.json"), JSON.stringify(out, null, 1));
  return out;
}
