#!/bin/bash
# 界面走查：用无头 Chrome 打开开发服务器（http://127.0.0.1:3103），执行 test/ui/<场景名>.scenario.mjs
# 截图存到 logs/ui-check/<场景名>/；出现控制台错误或断言失败时退出码非 0
# 步骤契约见 scripts/lib/ui-check.mjs 的文件头；check.sh scenario <场景名> 等同于本脚本
#
# 开发服务器不在运行时自动后台拉起（dev-server.sh start）；跑完不关闭，留给后续的场景与开发者
# 无头 Chrome 用独立的临时用户目录，跑完即退出并清理，不弹窗口，不碰日常浏览器
# 日志追加到 logs/ui-check.log（每次运行一段，便于回看历史）
#
# 退出码：0 通过；1 场景未通过；2 用法或环境问题（场景脚本不存在、Chrome 不存在、开发服务器起不来等）
# pipefail：保证管道中 node 的失败不被 tee 吞掉（否则场景失败时脚本仍以 0 退出，看起来像通过）
# 兼容 macOS 自带的 bash 3.2（不使用 set -u 等较新特性）
set -eo pipefail
cd "$(dirname "$0")/.." || exit 1
source scripts/lib/env.sh
mkdir -p logs

[ "$#" -eq 1 ] || { echo "用法: $0 <场景名>" >&2; exit 2; }
readonly SCENARIO="$1"

node scripts/lib/ui-check.mjs "$SCENARIO" 2>&1 | tee -a logs/ui-check.log
