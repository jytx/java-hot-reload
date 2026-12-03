# 统一补齐各脚本依赖的命令行环境。本文件只被 scripts/*.sh 在开头 source，不要直接执行。
#
# 为什么需要：脚本可能由不带登录环境的进程拉起（IDE、ZTools、自动化代理）。那种进程的 PATH 只有系统目录，
# 既没有 ~/.local/bin，也没有 nvm 注入的 node，node 与 pnpm 都找不到。
#
# 处理方式（顺序固定，结果可预期）：
#   1. 取 nvm 的 default 别名对应的 bin 目录，放在最前面。本机的 node 与 pnpm 都装在这个目录下
#      （pnpm 是该 node 下的全局包）。之所以排在 ~/.local/bin 之前：本机 ~/.local/bin/pnpm 是某个桌面应用
#      生成的转发 shim，它依赖的运行时目录一旦缺失就会失败；直接用 nvm 目录里的 pnpm 可以绕开这层不确定。
#   2. 再放 ~/.local/bin。
#   3. 调用方原有的 PATH 保持原序跟在后面。
# 这样脚本固定使用 nvm 默认版本的 node / pnpm，与登录 shell 里的选择一致。
#
# 兼容性（写新的 scripts/*.sh 时照此办理）：
#   - 按 macOS 自带的 bash 3.2 编写，不使用 set -u、mapfile、关联数组等较新的特性；
#   - 变量后面紧跟中文或全角标点时一律写成 ${VAR}。bash 3.2 在 UTF-8 语言环境下会把多字节字符的
#     第一个字节吞进变量名（$VAR： 取不到值，还会输出乱码）。

# nvm.sh 内部会引用未定义的变量，所以放在子 shell 里执行：既不受外层 set -e / set -u 影响，
# 它定义的 nvm 系列函数与对 PATH 的修改也不会泄漏到调用方脚本。
# --no-use：只加载 nvm 的函数，不在加载时自动切换版本（那一过程会打印提示）。
hr_nvm_bin=""
if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  hr_nvm_bin="$(
    set +e
    set +u
    . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" --no-use
    if nvm use default >/dev/null 2>&1 && [ -n "${NVM_BIN:-}" ] && [ -d "${NVM_BIN:-}" ]; then
      printf '%s' "$NVM_BIN"
    else
      # 没有 default 别名，或别名指向的版本未安装：退回已安装的最高版本
      ls -d "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin 2>/dev/null | sort -V | tail -n 1
    fi
  )"
fi

PATH="${hr_nvm_bin:+$hr_nvm_bin:}$HOME/.local/bin:$PATH"
export PATH
unset hr_nvm_bin

# 兜底：补完之后仍然找不到，就明确说出原因，而不是让后面的命令报出难懂的 command not found
if ! command -v node >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1; then
  echo "[env.sh] 找不到 node 或 pnpm。请确认：已安装 nvm 并设置了默认版本（nvm alias default <版本>），且在该版本下全局安装了 pnpm。" >&2
  exit 127
fi
