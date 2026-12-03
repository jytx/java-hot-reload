/**
 * @file 推送安装的远端命令构造（CommonJS，preload 侧，下载组）
 *
 * 全部是纯函数：输入版本号与路径，输出远端要执行的命令，便于单测直接断言命令文本。
 * 命令统一用 bash -c '<脚本>' hr <参数…> 的形式（实施约定 §5.1）：
 * 脚本与每个参数各自单引号转义，脚本内部只用 $1、$2 取参数，
 * 路径里的空格与 $ 不会被远端 shell 提前展开。
 *
 * 脚本里出现的 "$HOME" 由远端 bash 展开：安装目录跟着登录用户走，
 * 所以参数只传版本号，不传展开后的绝对路径。
 */

const { shellQuote } = require('../ssh/exec-channel.js');
const { DIR_STAT_FORMAT } = require('../ssh/dir-trust.js');
const { VERSION_PATTERN } = require('./versions.js');

/** 解压后必须存在的三个 jar（arthas-boot 启动时校验的就是这三个） */
const REQUIRED_JARS = Object.freeze(['arthas-core.jar', 'arthas-agent.jar', 'arthas-spy.jar']);

/**
 * 用 bash -c '<脚本>' hr <参数…> 的形式构造远端命令（实施约定 §5.1）
 * @param {string} script - 脚本（内部只用 $1、$2 取参数）
 * @param {string[]} args - 参数
 * @returns {string} 远端命令
 */
const remoteCommand = (script, args) =>
  `bash -c ${shellQuote(script)} hr ${args.map((arg) => shellQuote(arg)).join(' ')}`;

/**
 * 列出服务器上已安装的 Arthas 版本（~/.arthas/lib 下的目录名）
 * @returns {string} 远端命令
 */
const buildListInstalledCommand = () => remoteCommand('ls -1 "$HOME/.arthas/lib" 2>/dev/null || true', []);

/**
 * 检测服务器上有没有 unzip
 * @returns {string} 远端命令；输出 yes 或 no
 */
const buildUnzipDetectCommand = () => remoteCommand('command -v unzip >/dev/null 2>&1 && echo yes || echo no', []);

/**
 * 建上传目录的父目录（上传目录本身由 upload 独占创建，不能带 -p）
 *
 * -m 700：新建出来的目录只属主可写。
 * 不带 -m 时目录权限由远端的 umask 决定（umask 002 的机器上就是 775，group 可写），
 * 紧接着的 dir-trust 校验会以「其他用户可以改动其中的目录」把自己刚建的目录拒掉。
 * 目录已存在时 mkdir -p 不改它的权限，用户自己准备好的目录不受影响。
 * @param {string} remoteWorkDir - 上传根目录
 * @returns {string} 远端命令
 */
const buildMkdirUploadParentCommand = (remoteWorkDir) =>
  remoteCommand('mkdir -p -m 700 "$1"', [remoteWorkDir]);

/**
 * 读上传根目录的属主、权限与类型（输出交给 dir-trust.js 判断能不能往里写）
 * LC_ALL=C：文件类型一栏跟着区域设置翻译，固定成英文才认得出 directory
 * @param {string} remoteWorkDir - 上传根目录
 * @returns {string} 远端命令；输出形如 `root 1777 directory`
 */
const buildStatDirCommand = (remoteWorkDir) =>
  remoteCommand(`LC_ALL=C stat -c '${DIR_STAT_FORMAT}' "$1"`, [remoteWorkDir]);

/**
 * 建安装目录 ~/.arthas/lib/<版本>/arthas
 * @param {string} version - 版本号
 * @returns {string} 远端命令
 */
const buildMkdirInstallCommand = (version) => remoteCommand('mkdir -p "$HOME/.arthas/lib/$1/arthas"', [version]);

/**
 * 解压命令：有 unzip 用 unzip，没有就退回 jar 解压
 * @param {string} version - 版本号（安装目录由它拼出来）
 * @param {string} zipPath - 远端 zip 的路径
 * @param {boolean} hasUnzip - 服务器上有没有 unzip
 * @returns {string} 远端命令
 */
const buildExtractCommand = (version, zipPath, hasUnzip) =>
  hasUnzip
    ? remoteCommand(
        'target="$HOME/.arthas/lib/$1/arthas"; mkdir -p "$target" && unzip -q -o "$2" -d "$target"',
        [version, zipPath],
      )
    : remoteCommand(
        'target="$HOME/.arthas/lib/$1/arthas"; mkdir -p "$target" && cd "$target" && jar xf "$2"',
        [version, zipPath],
      );

/**
 * 把解压出来的 jar 搬到安装目录
 * 官方包解压后就是平铺的（jar 直接在安装目录里），这时什么都不用做；
 * 万一包里有两层目录，才把里面的 jar 复制上来。
 * @param {string} version - 版本号（安装目录由它拼出来）
 * @returns {string} 远端命令
 */
const buildFlattenCommand = (version) =>
  remoteCommand(
    'dir="$HOME/.arthas/lib/$1/arthas"; ' +
      'src=$(find "$dir" -maxdepth 2 -name arthas-core.jar -type f -print | head -n 1); ' +
      'if [ -n "$src" ]; then src=$(dirname "$src"); ' +
      'if [ "$src" != "$dir" ]; then cp -f "$src"/*.jar "$dir"/ ; fi; fi',
    [version],
  );

/**
 * 构造「确认三个 jar 都在」的检查命令
 * @param {string} version - 版本号（安装目录由它拼出来）
 * @returns {string} 检查命令；输出里每行一个文件名，全都有才算成功
 */
const buildJarCheckCommand = (version) =>
  remoteCommand(
    'dir="$HOME/.arthas/lib/$1/arthas"; shift; for f in "$@"; do if [ -f "$dir/$f" ]; then echo "$f"; fi; done',
    [version, ...REQUIRED_JARS],
  );

/**
 * 检查 boot jar 是否已经存在
 * @param {string} bootJarPath - boot jar 的远端绝对路径
 * @returns {string} 远端命令；输出 yes 或 no
 */
const buildBootJarCheckCommand = (bootJarPath) =>
  remoteCommand('if [ -f "$1" ]; then echo yes; else echo no; fi', [bootJarPath]);

/**
 * 从安装目录复制一份 boot jar 过去（脚本里再判一次存在就不复制：已存在不覆盖，那是共用的文件）
 * @param {string} version - 版本号
 * @param {string} bootJarPath - boot jar 的远端绝对路径
 * @returns {string} 远端命令
 */
const buildCopyBootJarCommand = (version, bootJarPath) =>
  remoteCommand(
    'src="$HOME/.arthas/lib/$1/arthas/arthas-boot.jar"; ' +
      'if [ ! -f "$2" ]; then ' +
      'if [ ! -f "$src" ]; then echo "安装目录缺少 arthas-boot.jar：$src" >&2; exit 1; fi; ' +
      'mkdir -p "$(dirname "$2")" && cp -f "$src" "$2"; ' +
      'fi',
    [version, bootJarPath],
  );

/**
 * 用新包里的 boot jar 换掉旧的那个（换之前先备份）
 *
 * 与 buildCopyBootJarCommand 的区别：那个「已存在就不复制」，这个是「已存在也换掉」。
 * 换之前先把原文件备份成 <路径>.bak-<时间戳>：boot jar 是同一台机器上多个节点共用的文件，
 * 换错了还能拿备份换回来。
 *
 * 两个文件内容完全相同时什么都不做（cmp -s 静默比较）：重复推同一个版本不会堆出一串备份。
 * @param {string} version - 版本号
 * @param {string} bootJarPath - boot jar 的远端绝对路径
 * @returns {string} 远端命令
 */
const buildReplaceBootJarCommand = (version, bootJarPath) =>
  remoteCommand(
    'src="$HOME/.arthas/lib/$1/arthas/arthas-boot.jar"; ' +
      'target="$2"; ' +
      'if [ ! -f "$src" ]; then echo "安装目录缺少 arthas-boot.jar：$src" >&2; exit 1; fi; ' +
      'if [ -f "$target" ] && cmp -s "$src" "$target"; then exit 0; fi; ' +
      'if [ -f "$target" ]; then cp -f "$target" "$target.bak-$(date +%Y%m%d%H%M%S)" || exit 1; fi; ' +
      'mkdir -p "$(dirname "$target")" && cp -f "$src" "$target"',
    [version, bootJarPath],
  );

/**
 * 删除上传目录（安装完把远端临时文件清掉）
 * @param {string} uploadDir - 上传目录
 * @returns {string} 远端命令
 */
const buildCleanupCommand = (uploadDir) => remoteCommand('rm -rf -- "$1"', [uploadDir]);

/**
 * 解析 ls 出来的已安装版本列表
 * @param {string} stdout - ls 的标准输出
 * @returns {string[]} 版本号
 */
const parseInstalledVersions = (stdout) =>
  stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => VERSION_PATTERN.test(line));

module.exports = {
  REQUIRED_JARS,
  remoteCommand,
  buildListInstalledCommand,
  buildUnzipDetectCommand,
  buildMkdirUploadParentCommand,
  buildStatDirCommand,
  buildMkdirInstallCommand,
  buildExtractCommand,
  buildFlattenCommand,
  buildJarCheckCommand,
  buildBootJarCheckCommand,
  buildCopyBootJarCommand,
  buildReplaceBootJarCommand,
  buildCleanupCommand,
  parseInstalledVersions,
};
