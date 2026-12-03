#!/bin/bash
# 前台启动开发服务器（给人用）：http://127.0.0.1:3103，Ctrl+C 结束
# public/plugin.json 的 development.main 指向这个地址，ZTools 开发者模式加载插件后即可调试
# 需要后台运行（自动化、界面走查）时用 dev-server.sh start / stop / status
# 日志输出到 logs/dev.log
# pipefail：保证管道中 pnpm 的失败不被 tee 吞掉
set -eo pipefail
cd "$(dirname "$0")/.." || exit 1
source scripts/lib/env.sh
mkdir -p logs

pnpm dev 2>&1 | tee logs/dev.log
