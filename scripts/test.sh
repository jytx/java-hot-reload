#!/bin/bash
# 运行全量单元测试（vitest）
# 并行开发期间各单元只查自己名下的文件，用 check.sh tests；本脚本留给骨架阶段与集成阶段
# 日志输出到 logs/test.log
# pipefail：保证管道中 pnpm 的失败不被 tee 吞掉（否则测试失败时脚本仍以 0 退出，看起来像通过）
set -eo pipefail
cd "$(dirname "$0")/.." || exit 1
source scripts/lib/env.sh
mkdir -p logs

pnpm test 2>&1 | tee logs/test.log
