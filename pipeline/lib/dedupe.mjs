// 跨区去重：同一 App（trackId 相同）在多区同时上榜时只保留一行，避免报告/页面被同一款刷屏。
// 主条目取“最年轻、榜位最强”的区作为代表证据，其余合并进 appearances。
export function dedupeApps(apps) {
  const byId = new Map();
  for (const a of apps) {
    const cur = byId.get(a.id);
    if (!cur) {
      byId.set(a.id, { ...a, appearances: [{ region: a.region, chart: a.chart, rank: a.rank }] });
      continue;
    }
    cur.appearances.push({ region: a.region, chart: a.chart, rank: a.rank });
    const better = (a.age_days ?? 9999) < (cur.age_days ?? 9999)
      || ((a.age_days ?? 9999) === (cur.age_days ?? 9999) && (a.rank ?? 999) < (cur.rank ?? 999));
    if (better) byId.set(a.id, { ...a, appearances: cur.appearances });
  }
  return [...byId.values()]
    .map((g) => ({
      ...g,
      appearances: g.appearances.sort((x, y) => (x.rank ?? 999) - (y.rank ?? 999)),
      region_count: g.appearances.length,
    }));
}
