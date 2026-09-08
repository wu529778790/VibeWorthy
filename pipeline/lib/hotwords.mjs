// 抖音热榜源（管道 E）：官方公开 JSON 接口（零 key，实测稳定）。
// 价值定位：微信榜看「谁在赚钱」，抖音热榜看「用户在讨论什么」——游戏/小游戏相关词浮上
// 全站热榜本身就是选题风向信号。只存档 + 标记，不做判定（全站热榜与小游戏选题相关性弱，避免噪音）。
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const API = "https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 VibeWorthyBot/0.1 (validation run)";

// 游戏相关词标记：词面命中即标记（收紧到游戏专属词，避免"上线/官方"这类泛词误中）。
// 全量 50 词照存（热榜本身就是内容风向的原材料），标记只影响前端展示与统计。
const GAME_PAT = /游戏|手游|开黑|上分|公测|内测|新赛季|版本更新|抽卡|氪金|通关|副本|装备/;

async function fetchJson(url, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (res.status === 429 || res.status >= 500) {
        if (attempt < retries) { await new Promise((r) => setTimeout(r, 15_000)); continue; }
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      if (attempt < retries) { await new Promise((r) => setTimeout(r, 10_000)); continue; }
      throw err;
    }
  }
}

export async function runHotwords(dataRoot, today) {
  const j = await fetchJson(API);
  if (j?.status_code !== 0 || !Array.isArray(j?.word_list)) {
    throw new Error(`抖音热榜接口异常：status_code=${j?.status_code}`);
  }
  const words = j.word_list.map((w, i) => ({
    rank: i + 1,
    word: w.word ?? null,
    hot_value: w.hot_value ?? null,
    label: w.label ?? null, // 平台分类标记（含义未公开，原样保留）
    is_game_related: GAME_PAT.test(w.word ?? ""),
  }));
  const gameWords = words.filter((w) => w.is_game_related);
  const payload = {
    fetched_at: new Date().toISOString(),
    active_time: j.active_time ?? null,
    source: "douyin-hotsearch-official", // 抖音官方热榜公开接口
    caliber: "content-hotwords", // 内容热词（非收入、非下载），选题风向参考
    game_related_count: gameWords.length,
    words,
  };
  await writeFile(join(dataRoot, today, "hotwords.json"), JSON.stringify(payload, null, 1));
  return {
    count: words.length,
    game_related: gameWords.length,
    game_words: gameWords.map((w) => w.word).slice(0, 5),
    active_time: payload.active_time,
  };
}
