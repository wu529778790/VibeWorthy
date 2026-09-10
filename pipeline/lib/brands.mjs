// 大厂/知名公司识别：上榜对“抄作业”没有参考价值（你不会去仿一个沃尔玛）。
// tier=brand 的条目在报告与前端默认隐藏（前端可手动打开）。
// 名单保持保守：只收“仿它没有意义”的量级——全球大厂、中日韩头部游戏/平台公司、连锁品牌 App。
// 名单外的中腰部工作室（如 Rusty Lake / Future Friends）不算 brand，它们本身就是可参考的同行。
const BRAND_FRAGMENTS = [
  // 全球科技/平台
  "google", "microsoft", "meta platforms", "facebook", "amazon", "apple inc", "walmart",
  "netflix", "spotify", "adobe", "paypal", "ebay", "shopify", "airbnb", "uber", "lyft",
  "tesla", "nike", "starbucks", "mcdonald", "7 brew", "disney", "warner", "hbo", "bbc",
  "yahoo", "tiktok", "linkedin", "oracle", "ibm", "samsung", "sony", "lg electronics",
  // 欧美游戏发行
  "electronic arts", "activision", "blizzard", "zynga", "gameloft", "ubisoft", "supercell",
  "riot games", "epic games", "take-two", "2k games", "2k sports", "paradox interactive",
  "rockstar", "marmalade game",
  // 日本：主机/手游大厂 + 柏青哥机厂商（日区付费榜常客）
  "sammy", "sega", "nintendo", "square enix", "bandai", "konami", "capcom", "level-5",
  "taito", "namco", "koei", "snk corporation", "gree", "mixi", "dena", "colopl",
  "cyberagent", "commseed", "takara tomy", "ponos",
  // 韩国
  "naver", "kakao", "netmarble", "ncsoft", "smilegate", "krafton", "nexon", "com2us",
  // 中国大厂
  "tencent", "腾讯", "netease", "网易", "mihoyo", "米哈游", "鹰角", "hypergryph",
  "莉莉丝", "lilith", "funplus", "三七", "完美世界", "baidu", "百度", "alibaba", "阿里巴巴",
  "bytedance", "字节", "xiaomi", "小米", "huawei", "华为", "oppo", "vivo", "lenovo", "联想",
  "meitu", "美图", "猎豹", "cheetah", "金山", "kingsoft", "bilibili", "哔哩", "爱奇艺",
  "iqiyi", "微博", "weibo", "搜狐", "sohu", "拼多多", "pinduoduo", "京东", "携程", "trip.com",
  "滴滴", "didi", "美团", "meituan", "心动网络", "tap4fun", "智明星通", "乐元素",
  "happy elements", "camel games", "elex",
  // 2026-09-10 复盘补漏（日更报告实测漏网的知名公司）
  "chipotle", "pokemon", "ポケモン", "阪急阪神", "hana securities", "x corp", "brew culture",
  "sunsoft", "devsisters", "snow corporation", "qualiarts", "farlight", "hortor", "taomee",
  "playdigious", "curve digital",
];

// developer_app_count：名下 App 数（仅对当日扫描过的少数条目已知）。
// ≥6 视为大厂矩阵；3-5 是中腰部 studio（可见但不打 indie 标）。
export function brandTier(developer, appCount = null) {
  const name = String(developer ?? "").toLowerCase();
  if (BRAND_FRAGMENTS.some((f) => name.includes(f))) return "brand";
  if (appCount == null) return null;
  if (appCount >= 6) return "brand";
  if (appCount >= 3) return "studio";
  if (appCount >= 1) return "indie";
  return null;
}
