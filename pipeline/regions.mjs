// 覆盖的热门区域（调研结论：美/日人均消费最高，中/韩/台/港为东亚核心，英/德为西方主力）。
// 接口实测（2026-09-04）：8 区旧版榜单 RSS 与新版官方 RSS 均可用。
// 调整区域只改这里，前端区域列表由 data/index.json 下发。
export const REGIONS = [
  { cc: "us", label: "美国" },
  { cc: "cn", label: "中国" },
  { cc: "jp", label: "日本" },
  { cc: "kr", label: "韩国" },
  { cc: "tw", label: "台湾" },
  { cc: "hk", label: "香港" },
  { cc: "gb", label: "英国" },
  { cc: "de", label: "德国" },
];
export const REGION_CCS = REGIONS.map((r) => r.cc);
export const REGION_LABELS = Object.fromEntries(REGIONS.map((r) => [r.cc, r.label]));
