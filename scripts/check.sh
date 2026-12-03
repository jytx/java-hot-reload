#!/bin/bash
# 并行开发期间「只查自己名下」的统一入口。全量检查请用 test.sh / build.sh。
#
#   check.sh tests <测试文件…>     只跑指定的测试文件，路径相对插件目录；失败时退出码非 0
#   check.sh types <路径片段…>     类型检查全工程，但只有报错行里含任一路径片段时退出码才非 0
#                                  （并行开发时各看各的，别人没写完的文件不挡住自己）；
#                                  不给片段时任何类型错误都算失败。
#                                  片段要写到自己名下的目录（如 src/components/hot），
#                                  写 src/components 会把五个页签组的错误都算成自己的
#   check.sh scenario <场景名>     等同 ui-check.sh <场景名>
#
# 日志：logs/check-tests-<进程号>.log、logs/check-types-<进程号>.log
#  文件名带进程号：七个单元并行时各自的日志不会互相覆盖，提示里的路径指向的确实是自己那一份
# 退出码：0 通过；1 检查未通过；2 用法错误。类型检查工具自身没跑起来（如配置损坏）同样按 1 退出。
set -eo pipefail
cd "$(dirname "$0")/.." || exit 1
source scripts/lib/env.sh
mkdir -p logs

readonly TEST_LOG="logs/check-tests-$$.log"
readonly TYPE_LOG="logs/check-types-$$.log"
# vue-tsc（--pretty false）每条错误的第一行：以文件路径开头，形如 src/a.ts(12,5): error TS2322: …
readonly ERROR_LINE='^[^(]+\([0-9]+,[0-9]+\): error TS[0-9]+:'

usage() {
  echo "用法:" >&2
  echo "  $0 tests <测试文件…>     只跑指定的测试文件" >&2
  echo "  $0 types <路径片段…>     类型检查，只对含路径片段的报错行判失败" >&2
  echo "  $0 scenario <场景名>     等同 ui-check.sh <场景名>" >&2
  exit 2
}

# ---- tests：只跑指定的测试文件 ----
cmd_tests() {
  [ "$#" -ge 1 ] || usage
  local missing=0
  local file
  for file in "$@"; do
    if [ ! -f "$file" ]; then
      echo "[check.sh] 测试文件不存在：${file}（路径相对插件目录）" >&2
      missing=1
    fi
  done
  [ "$missing" -eq 0 ] || exit 2
  pnpm exec vitest run "$@" 2>&1 | tee "$TEST_LOG"
}

# ---- types：全工程类型检查，按路径片段过滤报错行 ----
cmd_types() {
  # 状态码单独取：vue-tsc 有类型错误时以非 0 退出，属预期，不能让 set -e 在这里结束脚本
  local tool_status=0
  pnpm exec vue-tsc --noEmit --pretty false >"$TYPE_LOG" 2>&1 || tool_status=$?

  local total
  total="$(grep -c -E "$ERROR_LINE" "$TYPE_LOG" || true)"
  # 一条错误行都没有却失败了：说明类型检查工具自身没跑起来，按失败处理并原样给出输出
  if [ "$tool_status" -ne 0 ] && [ "$total" -eq 0 ]; then
    echo "[check.sh] 类型检查未能完成（vue-tsc 退出码 ${tool_status}），完整输出见 ${TYPE_LOG}：" >&2
    tail -n 30 "$TYPE_LOG" >&2
    exit 1
  fi

  local mine
  if [ "$#" -eq 0 ]; then
    mine="$(grep -E "$ERROR_LINE" "$TYPE_LOG" || true)"
  else
    # grep -F：路径片段按字面匹配，不当作正则
    local args=()
    local fragment
    for fragment in "$@"; do
      args+=(-e "$fragment")
    done
    mine="$(grep -E "$ERROR_LINE" "$TYPE_LOG" | grep -F "${args[@]}" || true)"
  fi

  if [ -n "$mine" ]; then
    echo "类型检查共 $total 个错误，以下落在你给的路径片段内，完整输出见 ${TYPE_LOG}："
    echo "$mine"
    exit 1
  fi
  if [ "$total" -gt 0 ]; then
    echo "类型检查共 $total 个错误，都不在你给的路径片段内（别人名下的，完整输出见 ${TYPE_LOG}）"
  else
    echo "类型检查通过"
  fi
}

# ---- scenario：转交 ui-check.sh（由界面走查工具的负责人提供）----
cmd_scenario() {
  [ "$#" -eq 1 ] || usage
  if [ ! -f scripts/ui-check.sh ]; then
    echo "[check.sh] scripts/ui-check.sh 尚未提供，无法执行场景「$1」" >&2
    exit 1
  fi
  # exec：让 ui-check.sh 顶替本进程，退出码与信号处理都原样透出
  exec bash scripts/ui-check.sh "$1"
}

[ "$#" -ge 1 ] || usage
readonly ACTION="$1"
shift

case "$ACTION" in
  tests) cmd_tests "$@" ;;
  types) cmd_types "$@" ;;
  scenario) cmd_scenario "$@" ;;
  *) echo "[check.sh] 未知子命令：$ACTION" >&2; usage ;;
esac
