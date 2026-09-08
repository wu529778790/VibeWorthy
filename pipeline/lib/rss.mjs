// RSS 2.0 输出：data/new.xml（管道 A）、data/signals.xml（管道 B）、data/arbitrage.xml（管道 C）。
// 每条目 description 为一句「为什么值得关注」，与报告口径一致。
const esc = (s) => String(s ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;");

const SITE = process.env.SITE_URL ?? "https://vibeworthy.shenzjd.com/";

function rssFeed({ file, title, link, description, items }) {
  const body = items.map((it) => {
    const guid = it.guid ?? it.link;
    return [
      "    <item>",
      `      <title>${esc(it.title)}</title>`,
      `      <link>${esc(it.link)}</link>`,
      `      <guid isPermaLink="${it.guid ? "false" : "true"}">${esc(guid)}</guid>`,
      it.pubDate ? `      <pubDate>${new Date(it.pubDate).toUTCString()}</pubDate>` : null,
      `      <description>${esc(it.description)}</description>`,
      "    </item>",
    ].filter(Boolean).join("\n");
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${esc(title)}</title>
    <link>${esc(link)}</link>
    <description>${esc(description)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${body}
  </channel>
</rss>
`;
}

// 四条 feed 的条目构造：把当日各管道结果映射成 RSS item
export function buildFeeds({ today, charts, trustmrr, showhn, indiehackers, producthunt, arbitrage, wxyx, hotwords, douyin }) {
  const appUrl = (a) => a.url ?? `https://apps.apple.com/${a.source_region ?? a.region}/app/id${a.id}`;
  // 预售/时区原因 releaseDate 可能晚于当前时刻：未来日期的 pubDate 是非法 feed 语义（阅读器会隐藏），此时不输出
  const pastIso = (iso) => (iso && new Date(iso).getTime() <= Date.now() ? iso : undefined);
  const appDesc = (a) =>
    `${a.region?.toUpperCase() ?? "?"} ${a.chart ?? ""} 榜 #${a.rank ?? "?"}` +
    (a.region_count > 1 ? ` · 另在 ${a.region_count - 1} 个区在榜` : "") +
    ` · 上架 ${a.age_days ?? "?"} 天` +
    (a.is_indie == null ? "" : a.is_indie ? " · 疑似独立开发者" : a.is_indie === false ? " · 非独立开发者" : "");

  const newItems = [
    ...(charts?.brand_new ?? []).map((a) => ({
      title: `🆕 ${a.name}（${a.category ?? "App"}）`,
      link: appUrl(a),
      description: `上架 ≤30 天即冲进榜单：${appDesc(a)}`,
      pubDate: pastIso(a.releaseDate),
    })),
    ...(showhn?.items ?? []).slice(0, 15).map((h) => ({
      title: `Show HN：${h.name}`,
      link: h.url,
      guid: h.hn_url,
      description: `Hacker News 新发布 · ${h.points} 分 ${h.comments} 评`,
      pubDate: h.created_at ?? undefined,
    })),
  ];

  const signalItems = [
    ...(charts?.fresh ?? []).map((a) => ({
      title: `🔥 ${a.name}（${a.category ?? "App"}）`,
      link: appUrl(a),
      description: `上架 ≤90 天即上榜，被市场验证：${appDesc(a)}`,
      pubDate: pastIso(a.releaseDate),
    })),
    ...(trustmrr?.new_faces ?? []).map((s) => ({
      title: `💰 ${s.name}（TrustMRR 新面孔）`,
      link: s.url,
      guid: `trustmrr:${s.slug}:${today}`,
      description: s.revenue_last30d != null
        ? `收入经支付渠道验证：近 30 天 $${Math.round(s.revenue_last30d).toLocaleString()}${s.on_sale ? " · 正在出售" : ""} · 数据来源 TrustMRR`
        : `收入经支付渠道验证 · 数据来源 TrustMRR`,
    })),
    ...(trustmrr?.revenue_movers ?? []).map((s) => ({
      title: `📈 ${s.name}（收入 ${s.revenue_delta > 0 ? "+" : ""}${Math.round(s.revenue_delta * 100)}%）`,
      link: s.url,
      guid: `trustmrr:${s.slug}:moved:${today}`,
      description: `近 30 天收入 $${Math.round(s.prev_revenue_last30d).toLocaleString()} → $${Math.round(s.revenue_last30d).toLocaleString()} · 经支付渠道验证 · 数据来源 TrustMRR`,
    })),
  ];

  const arbItems = (arbitrage?.opportunities ?? []).map((r) => ({
    title: `🌍 ${r.name}：${r.arbitrage_hint}`,
    link: appUrl(r),
    description: r.regions?.[r.source_region]?.evidence ?? "跨区上架矩阵空缺，候选线索需人工复核",
  }));

  // Web 动态：Indie Hackers（自报收入）+ Product Hunt（社区 launch）。与验证档严格区分。
  const webItems = [
    ...(indiehackers?.new_faces ?? []).map((s) => ({
      title: `🧑‍💻 ${s.name}（Indie Hackers 新面孔）`,
      link: s.url,
      guid: `indiehackers:${s.slug}:${today}`,
      description:
        (s.tagline ? `${s.tagline} · ` : "") +
        (s.revenue_monthly != null ? `自报收入 $${s.revenue_monthly.toLocaleString()}/mo（未经验证）` : "自报收入未知（未经验证）"),
      pubDate: undefined,
    })),
    ...(producthunt?.items ?? []).map((p) => ({
      title: `🚀 ${p.name}（Product Hunt）`,
      link: p.url,
      guid: `producthunt:${p.id}:${today}`,
      description: p.tagline ?? "Product Hunt 新发布",
      pubDate: p.published ?? undefined,
    })),
  ];

  // 小游戏信号（管道 E）：新进畅销榜/跃升进赚钱信号，新游榜新面孔进新动态，抖音月榜进 Web 动态
  const wxRise = [
    ...(wxyx?.signals?.new_in_bestsell ?? []).map((g) => ({
      title: `🎮 ${g.name}（新进微信小游戏畅销榜 #${g.rank}）`,
      link: g.url,
      guid: `wxyx:${g.pkg_name}:new:${today}`,
      description: `冲进微信小游戏畅销榜第 ${g.rank} 名（应用宝官方榜，收入排名代理，估算口径）${g.developer ? ` · 开发商 ${g.developer}` : ""}`,
    })),
    ...(wxyx?.signals?.risers ?? []).map((g) => ({
      title: `🎮 ${g.name}（微信小游戏畅销榜 ↑${g.rank_delta}，#${g.prev_rank}→#${g.rank}）`,
      link: g.url,
      guid: `wxyx:${g.pkg_name}:up:${today}`,
      description: `畅销榜 #${g.prev_rank} → #${g.rank}（+${g.rank_delta}），收入上升信号（应用宝官方榜，估算口径）`,
    })),
  ];
  const wxNew = (wxyx?.signals?.new_games_faces ?? []).map((g) => ({
    title: `🎮🆕 ${g.name}（微信小游戏新游榜 #${g.rank}）`,
    link: g.url,
    guid: `wxyx:${g.pkg_name}:${today}`,
    description: `进入微信小游戏新游榜（应用宝官方榜）${g.developer ? ` · 开发商 ${g.developer}` : ""}`,
  }));
  const dyItems = [];
  if (douyin && !douyin.skipped) {
    dyItems.push({
      title: `📱 抖音小游戏月榜（${douyin.month}）：${douyin.top10[0] ?? ""} 居首`,
      link: douyin.article_url,
      guid: `wxyx-douyin:${douyin.month}`,
      description: `ADX 月度畅销榜 Top10：${douyin.top10.join("、")} · 经 GameLook 摘要引用`,
    });
  }
  if (hotwords && (hotwords.game_related ?? hotwords.game_related_count)) {
    dyItems.push({
      title: `🔍 抖音热词上榜 ${hotwords.game_related} 条游戏相关`,
      link: "https://www.iesdouyin.com/",
      guid: `hotwords:${today}`,
      description: `游戏/小游戏相关：${(hotwords.game_words ?? []).join("、")}（选题风向参考）`,
    });
  }

  return {
    "new.xml": rssFeed({
      title: `VibeWorthy · 新动态（${today}）`,
      link: SITE,
      description: "今日新上架：App Store 冲榜新面孔、Show HN 新发布与微信小游戏新游榜",
      items: [...newItems, ...wxNew],
    }),
    "signals.xml": rssFeed({
      title: `VibeWorthy · 赚钱信号（${today}）`,
      link: SITE,
      description: "被验证的赚钱信号：年轻 App 上榜 + TrustMRR 验证收入 + 微信小游戏畅销榜变动",
      items: [...signalItems, ...wxRise],
    }),
    "arbitrage.xml": rssFeed({
      title: `VibeWorthy · 搬运机会（${today}）`,
      link: SITE,
      description: "跨区搬运机会：一区在榜、另一区空缺的候选线索",
      items: arbItems,
    }),
    "web.xml": rssFeed({
      title: `VibeWorthy · Web 动态（${today}）`,
      link: SITE,
      description: "Indie Hackers 自报收入新面孔、Product Hunt 新发布（非验证信号）与抖音小游戏月榜",
      items: [...webItems, ...dyItems],
    }),
  };
}
