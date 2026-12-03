#!/bin/bash
# 热更新页布局回归：在 800×660 无头 Chrome 中跑成功 / 失败 / 生产三条链路，核对日志区可见与滚底
# 日志输出到 logs/hot-layout.log；复用 ui-check 的独立临时 Chrome，不弹窗口、不碰日常浏览器
set -eo pipefail
cd "$(dirname "$0")/.." || exit 1
source scripts/lib/env.sh
mkdir -p logs

[ "$#" -eq 1 ] || { echo "用法: $0 <default|fail|prod>" >&2; exit 2; }
case "$1" in
  default|fail|prod) ;;
  *) echo "未知场景：$1（可用：default / fail / prod）" >&2; exit 2 ;;
esac

node scripts/lib/hot-layout-check.mjs "$1" 2>&1 | tee logs/hot-layout.log
