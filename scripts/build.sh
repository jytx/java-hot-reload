#!/bin/bash
# 构建生产版本（vue-tsc 类型检查 + vite 构建）
# 产物输出到 dist/，连同 public/ 中的 plugin.json、preload.js、host/ 模块、logo.png
# 构成完整插件应用目录，可直接被 ZTools 开发者模式加载
# 额外步骤（改自 ssh-reverse-proxy/scripts/build.sh，保留其 ssh2 依赖平铺与产物自检）：
#   1. 产物态 plugin.json 剔除 development 配置
#   2. 拷贝 preload 依赖的 ssh2 纯 JS 模块树到 dist/node_modules
#      （可选原生依赖 cpu-features / nan 不拷贝，宿主环境下 ssh2 自动回退纯 JS 加密）
#   3. 产物自检，任一不通过则构建失败
# 日志输出到 logs/build.log
# pipefail：保证管道中 pnpm 的失败不被 tee 吞掉
# 兼容 macOS 自带的 bash 3.2
set -eo pipefail
cd "$(dirname "$0")/.." || exit 1
source scripts/lib/env.sh
mkdir -p logs

pnpm build 2>&1 | tee logs/build.log

# ---- 产物态 plugin.json 剔除 development 配置 ----
# development.main 指向 dev server，开发者模式加载 dist 时宿主会优先连它；
# 产物目录必须回退到 main=index.html，否则 dev server 未启动时插件白屏
node --input-type=commonjs -e '
const fs = require("fs");
const p = "dist/plugin.json";
const json = JSON.parse(fs.readFileSync(p, "utf8"));
delete json.development;
fs.writeFileSync(p, JSON.stringify(json, null, 2) + "\n");
console.log("[build.sh] dist/plugin.json 已剔除 development 字段");
' | tee -a logs/build.log

# ---- 入口文件完整性 ----
# public/ 是原样拷进 dist 的，vite 不会因为缺了某个入口而失败；这里显式核对，缺文件时给出明确提示
for entry in dist/index.html dist/plugin.json dist/preload.js dist/logo.png dist/host/event-bridge.js dist/host/arthas-download.js; do
  if [ ! -f "$entry" ]; then
    echo "[build.sh] 产物缺少入口文件：$entry" | tee -a logs/build.log >&2
    exit 1
  fi
done
echo "[build.sh] 产物入口文件齐全" | tee -a logs/build.log

# ---- 拷贝 preload 运行时依赖，并自检产物 ----
# 依赖收集：从 ssh2 出发递归收集全部硬依赖（跳过 optionalDependencies 原生模块，
# 宿主下 ssh2 自动回退纯 JS 加密），dereference 解开 pnpm 符号链接平铺拷贝；
# 同名不同版本以先拷贝者为准（ssh2 依赖树很小，实际无版本冲突）。
# 只拷运行时文件：上游包自带的测试夹具（含其公开的测试私钥）、示例、开发配置、
# 原生模块构建脚本不带进产物；util/ 保留（Windows 下 Pageant 认证需要）。
# 随后对整个 dist 做两项自检，任一不通过则构建失败：
#   1. 不得夹带密钥文件、原生二进制、测试/示例目录、点开头的条目；
#   2. ssh2 全部运行时模块与各依赖主入口可逐个加载（证明过滤后无文件缺失）。
# dist/node_modules 是上一次构建的产物，清空重建（约定允许的唯一一处文件清理）
rm -rf dist/node_modules
mkdir -p dist/node_modules
node --input-type=commonjs -e '
const fs = require("fs");
const path = require("path");
const { createRequire } = require("module");
const root = process.cwd();
const dist = path.join(root, "dist");
const modules = path.join(dist, "node_modules");
/** 依赖包顶层不随产物发布的条目（测试、示例、构建脚本）；点开头的开发配置另行排除 */
const SKIPPED_ENTRIES = new Set(["test", "tests", "__tests__", "example", "examples", "Jenkinsfile", "install.js", "tests.js"]);
/** 产物中不允许出现的目录名 */
const BAD_DIRS = new Set(["test", "tests", "__tests__", "example", "examples"]);
/** 产物中不允许出现的文件名：私钥/证书、原生二进制 */
const BAD_FILE = /^id_(rsa|dsa|ecdsa|ed25519)|_key$|\.pem$|\.ppk$|\.node$|\.dll$|\.so$|\.dylib$|^openssh_/;
/** 判断包内路径是否属于运行时文件（按包根下第一段判断；包根本身恒为运行时） */
const isRuntimeEntry = (pkgDir, src) => {
  const top = path.relative(pkgDir, src).split(path.sep)[0];
  return !top.startsWith(".") && !SKIPPED_ENTRIES.has(top);
};
/** 递归收集目录下的全部条目路径（目录与文件都含） */
const walk = (dir) => {
  const paths = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    paths.push(full);
    if (entry.isDirectory()) paths.push(...walk(full));
  }
  return paths;
};
/** 找出产物中不该发布的路径 */
const findOffenders = (distDir) =>
  walk(distDir).filter((full) => {
    const name = path.basename(full);
    if (name.startsWith(".")) return true;
    return fs.statSync(full).isDirectory() ? BAD_DIRS.has(name) : BAD_FILE.test(name);
  });
const copied = [];
const seen = new Set();
/** 拷贝单个依赖包（仅运行时文件），并递归处理其硬依赖 */
const copyTree = (name, fromDir) => {
  const req = createRequire(path.join(fromDir, "noop.js"));
  const dir = path.dirname(req.resolve(name + "/package.json"));
  if (seen.has(name)) return;
  seen.add(name);
  fs.cpSync(dir, path.join(modules, name), { recursive: true, dereference: true, filter: (src) => isRuntimeEntry(dir, src) });
  copied.push(name);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  for (const dep of Object.keys(pkg.dependencies || {})) copyTree(dep, dir);
};
/** 逐个加载 ssh2 运行时模块与各依赖主入口，返回加载数量 */
const loadRuntime = () => {
  let loaded = 0;
  for (const full of walk(path.join(modules, "ssh2", "lib"))) {
    if (!full.endsWith(".js")) continue;
    require(full);
    loaded += 1;
  }
  for (const name of copied) {
    require(path.join(modules, name));
    loaded += 1;
  }
  return loaded;
};
copyTree("ssh2", root);
const offenders = findOffenders(dist);
if (offenders.length > 0) {
  console.error("[build.sh] 产物夹带了不该发布的文件/目录：");
  for (const item of offenders.slice(0, 20)) console.error("  " + path.relative(root, item));
  process.exit(1);
}
console.log("[build.sh] 已拷贝依赖: " + copied.join(" "));
console.log("[build.sh] 产物自检通过；运行时模块可加载 " + loadRuntime() + " 个");
' | tee -a logs/build.log

# ---- 假宿主不得进入生产产物 ----
# 约定 §6：假宿主只在开发环境加载，生产构建里 import.meta.env.DEV 被替换成 false，
# 整个分支连同动态 import 一起被消除。但那只是「按约定应该如此」，没人检查过：
# 各组实现后若有人从 src/dev/ 导入常量，假宿主的代码就会被打进产物而无人察觉。
# 所以这里直接扫产物：出现下列任一特征就判定失败。
# 特征取自 src/dev/ 下的真实标识符与路径（不是随便编的关键词），命中即说明假宿主漏进了产物。
node --input-type=commonjs -e '
const fs = require("fs");
const path = require("path");
const root = process.cwd();
const dist = path.join(root, "dist");
/**
 * 假宿主的特征：全部取自 src/dev/ 里的标识符与服务器 id。
 *
 * 两个原则：
 * 1. 不用会被 Vite 摇树优化掉的标识符（MOCK_SERVER_IDS 这类名字）：只 import 一个常量时，
 *    产物里可能已经找不到那个名字，但字面量还在，所以同时用字面量兜底。
 * 2. 绝不用主机地址（如 192.168.1.101）当特征：那是业务示例数据，方案与布局图里满篇都是，
 *    任何页面模板里的提示文案或 placeholder 写了它都会让构建失败，报错与真实原因完全不符。
 *    服务器 id（srv-1xx）不会出现在界面文案里（界面显示的是主机地址），用它既严格又不会误伤。
 */
const MOCK_MARKERS = [
  "srv-101",
  "srv-102",
  "srv-103",
  "srv-104",
  "installMockHost",
  "installMockHostFromUrl",
  "MOCK_SERVER_IDS",
  "MOCK_PROJECT_ROOT",
  "createMockPipeline",
  "createMockArthas",
  "createMockServers",
  "createMockProjects",
  "mock-host",
  "mock-data",
  "mock-pipeline",
  "mock-arthas",
  "mock-processes",
  "mock-transfer",
  "mock-config",
];
/** 只扫产物里的 JS 与 HTML（样式表里不会有这些标识符） */
const walk = (dir) => {
  const paths = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) paths.push(...walk(full));
    else paths.push(full);
  }
  return paths;
};
const hits = [];
for (const file of walk(dist)) {
  if (!/\.(js|mjs|cjs|html)$/.test(file)) continue;
  const content = fs.readFileSync(file, "utf8");
  for (const marker of MOCK_MARKERS) {
    if (content.includes(marker)) hits.push(`${path.relative(root, file)} 含「${marker}」`);
  }
}
if (hits.length > 0) {
  console.error("[build.sh] 产物里混进了假宿主（src/dev/）的代码：");
  for (const item of hits.slice(0, 20)) console.error("  " + item);
  console.error("  假宿主只能在开发环境加载，生产产物里不得出现。");
  process.exit(1);
}
console.log("[build.sh] 产物自检通过：未发现假宿主代码");
' | tee -a logs/build.log
