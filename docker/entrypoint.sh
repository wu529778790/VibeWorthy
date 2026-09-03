#!/bin/sh
set -e

# 首次部署或 RSS 缺失时先跑一轮管道（约 5-6 分钟），保证站点开箱有数据、RSS 可订阅
if [ ! -f data/new.xml ] || [ ! -f "data/$(date +%F)/report.md" ]; then
  echo "[entrypoint] 缺今日快照或 RSS，先跑一轮管道…"
  node pipeline/run-all.mjs || echo "[entrypoint] 管道首轮失败，站点先以现有数据服务"
fi

crond -b
echo "[entrypoint] crond 已启动，每天 04:00（北京时间）运行 pipeline"
exec "$@"
