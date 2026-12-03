#!/bin/bash
# 后台启停开发服务器（给自动化用）：不占终端、不弹窗口，进程独立于调用方
#   start   后台启动 http://127.0.0.1:3103；已启动时直接成功。
#           等端口真正可访问后才返回成功；启动失败时打印日志尾部并以 1 退出
#   stop    结束后台进程；未在运行时直接成功
#   status  打印运行状态
#
# PID 写在 logs/dev.pid，日志在 logs/dev.log
# 退出码：start / stop 成功为 0，失败为 1；status 运行中为 0、未运行为 3；用法错误为 2
#
# 端口固定为 3103（vite.config.ts 的 strictPort）：被别的程序占用时 start 会失败并说明原因，而不是换端口，
# 因为 public/plugin.json 的 development.main 写死了这个地址。
# 兼容 macOS 自带的 bash 3.2（不使用 set -u、mapfile 等较新特性）。
set -eo pipefail
cd "$(dirname "$0")/.." || exit 1
source scripts/lib/env.sh
mkdir -p logs

readonly PID_FILE="logs/dev.pid"
readonly LOG_FILE="logs/dev.log"
readonly HOST="127.0.0.1"
readonly PORT="3103"
# start / stop 最多等待的步数，每步 0.5 秒
readonly START_WAIT_STEPS="60"
readonly STOP_WAIT_STEPS="20"
readonly VITE_SCRIPT="$PWD/node_modules/vite/bin/vite.js"
# 启动互斥用的锁目录：mkdir 是原子的，两个并发 start 只有一个能拿到锁
readonly LOCK_DIR="logs/.dev-server.lock"
# 等锁的步数，每步 0.5 秒（最多等 10 秒）
readonly LOCK_WAIT_STEPS="20"

usage() {
  echo "用法: $0 start|stop|status" >&2
  exit 2
}

# 拿启动锁：拿不到就等，等到超时算失败。
# 为什么要锁：两个单元同时跑 ui-check 时，两次 start 会都通过「端口没被占用」的检查，
# 各拉起一个 vite；后一个因端口冲突退出，PID 文件却记下它，真正在跑的那个成了孤儿，
# 之后 start / stop / status 全部失效。
#
# 自愈：锁目录里记着持锁者的进程号。持锁者被 kill -9（自动化进程常被强杀）时锁目录会残留，
# 这时后来的 start 读出那个进程号，发现它已经不在了，就把残留锁清掉重新拿——
# 不能因为一次强杀就让所有单元的 ui-check 都起不来开发服务器。
acquire_lock() {
  local step=0
  while ! mkdir "$LOCK_DIR" 2>/dev/null; do
    # 残留锁自愈：持锁者还活着就等它退出；已经不在了就清掉锁重来
    local holder
    holder="$(tr -d '[:space:]' < "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [ -z "$holder" ] || ! kill -0 "$holder" 2>/dev/null; then
      echo "[dev-server.sh] 发现残留的启动锁（持锁进程 ${holder:-未知} 已不在），清理后重试" >&2
      release_lock
      continue
    fi
    if [ "$step" -ge "$LOCK_WAIT_STEPS" ]; then
      echo "[dev-server.sh] 等不到启动锁（${LOCK_DIR}，持锁进程 $holder 仍在运行），请等它结束再试" >&2
      return 1
    fi
    sleep 0.5
    step=$((step + 1))
  done
  # 锁目录里放自己的进程号：进程被杀时锁不会一直留着
  echo "$$" > "$LOCK_DIR/pid"
  return 0
}

# 释放启动锁
release_lock() {
  rm -rf "$LOCK_DIR" 2>/dev/null || true
}

# 读出 PID 文件里记录的进程号；文件不存在、为空或内容不是数字时输出空串
recorded_pid() {
  [ -f "$PID_FILE" ] || { echo ""; return 0; }
  local pid
  pid="$(tr -d '[:space:]' < "$PID_FILE")"
  case "$pid" in
    '' | *[!0-9]*) echo "" ;;
    *) echo "$pid" ;;
  esac
}

# PID 文件记录的进程是否还在，且确实是本工程的 vite 开发服务器。
# 多校验一步命令行：机器重启或进程结束后 PID 可能被别的进程复用，不能只看「这个 PID 还活着」
is_dev_server() {
  local pid="$1"
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  local command_line
  command_line="$(ps -o command= -p "$pid" 2>/dev/null || true)"
  case "$command_line" in
    *"$VITE_SCRIPT"*) return 0 ;;
  esac
  return 1
}

# 端口上是否已有程序在监听。用 node 自带的 net 模块探测，不依赖 lsof / nc / curl
port_in_use() {
  node --input-type=commonjs -e '
    const socket = require("net").connect(Number(process.argv[1]), process.argv[2]);
    const settle = (code) => { socket.destroy(); process.exit(code); };
    socket.setTimeout(800);
    socket.on("connect", () => settle(0));
    socket.on("error", () => settle(1));
    socket.on("timeout", () => settle(1));
  ' "$PORT" "$HOST"
}

# 端口的监听者是不是指定的进程。
# 用 lsof 列出监听该端口的进程号：vite 是 node 进程，lsof 给出的正是它。
# 取不到（没有 lsof、或进程刚退出）时返回 1：宁可判失败，也不把 PID 文件写成一个不是监听者的进程
is_port_owner() {
  local pid="$1"
  local owners
  owners="$(/usr/sbin/lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null || true)"
  [ -n "$owners" ] || return 1
  # lsof 可能列出多个（IPv4 与 IPv6 各一行），逐个比对
  local owner
  for owner in $owners; do
    [ "$owner" = "$pid" ] && return 0
  done
  return 1
}

start() {
  # 先拿锁：检查与启动之间必须串行，否则并发 start 会各拉起一个 vite
  acquire_lock || return 1
  # 无论从哪一步退出都释放锁
  trap 'release_lock' RETURN

  local pid
  pid="$(recorded_pid)"
  if is_dev_server "$pid"; then
    echo "开发服务器已在运行（PID ${pid}，http://$HOST:${PORT}）"
    return 0
  fi
  if port_in_use; then
    echo "[dev-server.sh] 端口 $PORT 已被其它程序占用，不是本脚本启动的开发服务器。" >&2
    echo "  可先用 lsof -nP -iTCP:$PORT -sTCP:LISTEN 查看占用者；结束它后再启动。" >&2
    return 1
  fi
  if [ ! -f "$VITE_SCRIPT" ]; then
    echo "[dev-server.sh] 找不到 ${VITE_SCRIPT}，请先在插件目录执行 pnpm install" >&2
    return 1
  fi

  # 每次启动都用一份新日志（清空而不是删除文件）
  : > "$LOG_FILE"
  local new_pid
  new_pid="$(node scripts/lib/dev-launch.mjs "$PWD" "$LOG_FILE")" || {
    echo "[dev-server.sh] 拉起开发服务器失败" >&2
    return 1
  }
  case "$new_pid" in
    '' | *[!0-9]*)
      echo "[dev-server.sh] 启动器没有返回进程号，日志尾部：" >&2
      tail -n 30 "$LOG_FILE" >&2
      return 1
      ;;
  esac

  # 等端口可访问才算启动成功；进程中途退出则判定失败并把日志交给调用方
  local step=0
  while ! port_in_use; do
    if ! kill -0 "$new_pid" 2>/dev/null; then
      echo "[dev-server.sh] 开发服务器启动失败，日志尾部（${LOG_FILE}）：" >&2
      tail -n 30 "$LOG_FILE" >&2
      return 1
    fi
    if [ "$step" -ge "$START_WAIT_STEPS" ]; then
      echo "[dev-server.sh] 等待 $((START_WAIT_STEPS / 2)) 秒后端口仍未就绪（进程 $new_pid 仍在），请查看 $LOG_FILE" >&2
      return 1
    fi
    sleep 0.5
    step=$((step + 1))
  done

  # 端口通了还不够：还得确认监听者就是本次启动的那个进程。
  # 否则「端口被别人占着、我拉起的 vite 随后因端口冲突退出」这种情况会被误判成启动成功，
  # PID 文件记下一个已经死掉的进程，真正在跑的服务器成了孤儿。
  if ! is_port_owner "$new_pid"; then
    echo "[dev-server.sh] 端口 ${PORT} 上监听的不是本次启动的进程（${new_pid}），启动失败，日志尾部（${LOG_FILE}）：" >&2
    tail -n 30 "$LOG_FILE" >&2
    echo "  端口已被别的程序占用，可先用 lsof -nP -iTCP:$PORT -sTCP:LISTEN 查看占用者。" >&2
    return 1
  fi

  # 确认无误后才写 PID 文件：写进去的就是真正在监听端口的那个进程
  echo "$new_pid" > "$PID_FILE"
  echo "开发服务器已启动（PID ${new_pid}，http://$HOST:${PORT}），日志：$LOG_FILE"
}

stop() {
  local pid
  pid="$(recorded_pid)"
  if ! is_dev_server "$pid"; then
    # 留着旧 PID 容易误导，清空而不是删除
    : > "$PID_FILE"
    echo "开发服务器未在运行"
    return 0
  fi
  kill -TERM "$pid"
  local step=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$step" -ge "$STOP_WAIT_STEPS" ]; then
      kill -KILL "$pid"
      break
    fi
    sleep 0.5
    step=$((step + 1))
  done
  : > "$PID_FILE"
  echo "开发服务器已停止（PID ${pid}）"
}

status() {
  local pid
  pid="$(recorded_pid)"
  if is_dev_server "$pid"; then
    echo "running pid=$pid url=http://$HOST:$PORT log=$LOG_FILE"
    return 0
  fi
  echo "stopped"
  return 3
}

[ "$#" -eq 1 ] || usage
case "$1" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) usage ;;
esac
