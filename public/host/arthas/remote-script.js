/**
 * @file 远端命令构造（CommonJS，preload 侧纯函数模块）
 *
 * 约定 §5.1：远端命令统一用 `bash -c '<脚本>' hr <参数…>` 的形式——
 * 脚本与每个参数各自做单引号转义（' → '\''），脚本内部只用 $1、$2 取参数。
 * 这样做的关键原因：内部类文件名里带 $（X$1.class），
 * 放在双引号里会被远端 shell 展开，放在单引号里传给 arthas-boot 就不会被展开。
 *
 * 所有会被远端 shell 看到的东西都走参数位（$1、$2…），脚本本身只留固定字面量，
 * 这样构造出来的命令不需要按内容做转义猜测。
 *
 * 单引号转义复用 SSH 通道里的那一份（ssh/shell-quote.js 的 shellQuote），
 * 不各抄一份：下载组也从那里取，两边行为必须一致。
 *
 * 凡是远端 JVM 要输出文字的命令（arthas-boot、独立反编译）都带 -Dfile.encoding=UTF-8：
 * 服务器的区域设置不是 UTF-8 时，JVM 会按区域编码输出，中文全变成 `?`。
 * 差异预览的两端若只有一端这样，逐行 diff 会把每一行中文都报成差异；两端都这样则被掩盖成「一致」。
 */

const { shellQuote } = require('../ssh/shell-quote.js');

/** arthas-boot 命令的远端 timeout（秒）：与本地 exec 的默认超时一致 */
const ARTHAS_TIMEOUT_SECONDS = 120;

/** JVM 以 UTF-8 输出文字：放在 -jar / -cp 之前才是 JVM 参数，放在后面会被当成应用的参数 */
const UTF8_OPTION = '-Dfile.encoding=UTF-8';

/**
 * 从 boot jar 里读版本号的命令（变量 $boot 是 boot jar 的路径）：manifest 的 Implementation-Version，
 * 或包里 pom.properties 的 version。读不到就没有输出（按契约返回 null）。
 * 探测（HR:BOOTVER 段）与执行前确认版本（listVersionsCommand）都用这一段，不各写一份。
 */
const BOOT_VERSION_COMMANDS = [
  `unzip -p "$boot" META-INF/MANIFEST.MF 2>/dev/null | grep -i -m1 'Implementation-Version'`,
  `unzip -p "$boot" 'META-INF/maven/*/pom.properties' 2>/dev/null | grep -i -m1 '^version='`,
];

/**
 * 探测脚本（实施约定 §5.2）：先 ps，再依次打印各段标记与结果。
 * $1 = 远端 java 路径；$2 = arthas-boot.jar 路径。
 * HR:BOOTVER 是为契约里的 bootJarMajorVersion 追加的一段。
 * java -version 的输出不截断：设了 JAVA_TOOL_OPTIONS / _JAVA_OPTIONS 时，JVM 会先打一行
 * `Picked up JAVA_TOOL_OPTIONS: …`，版本号在第二行；只看第一行就取不到版本，整个热更新都做不了。
 */
const PROBE_SCRIPT = [
  // ps 的列名后面不能带「=」：
  // 「ps -eo pid=,user=,lstart=,args=」这种「空表头」写法是 procps-ng 4.x 才有的，
  // 3.3.10（不少 CentOS 7 / Ubuntu 16.04 的机器还是它）会把它当成一个列名，
  // 结果只打印出 PID 一列，user 与命令行全丢 —— 后面一个 java 进程都解析不出来，
  // 界面就只显示「没有匹配到目标进程」。
  // 不带「=」的写法两个版本都认，代价是多一行表头（表头行不匹配进程行的格式，解析时会被跳过）。
  // -ww：命令行不按宽度截断（有的启动参数动辄上千字，截断了就匹配不上）。
  'LC_ALL=C ps -ww -eo pid,user,lstart,args',
  'echo \'@@HR:JAVA\';  { "$1" -version; } 2>&1',
  'echo \'@@HR:LIB\';   ls -1 "$HOME/.arthas/lib" 2>/dev/null',
  'echo \'@@HR:BOOT\';  test -f "$2" && echo yes || echo no',
  'echo \'@@HR:UNZIP\'; command -v unzip >/dev/null 2>&1 && echo yes || echo no',
  'echo \'@@HR:JAR\';   command -v jar   >/dev/null 2>&1 && echo yes || echo no',
  'echo \'@@HR:BOOTVER\'; boot="$2"',
  ...BOOT_VERSION_COMMANDS,
  "echo '@@HR:END'",
].join('\n');

/**
 * 列出登录用户已安装的 Arthas 版本，并读出 boot jar 自己的版本号。
 * $1 = boot jar 路径。输出分 LIB 与 BOOTVER 两段标记（都带 HR 前缀，写法同探测脚本），解析见 probe-parse.js 的 parseLibAndBoot。
 * 执行前要用 boot jar 的大版本挑库（3.x 的 boot 只认 3.x 的库），所以这两样一起取。
 */
const LIST_VERSIONS_SCRIPT = [
  "echo '@@HR:LIB'",
  'ls -1 "$HOME/.arthas/lib" 2>/dev/null',
  "echo '@@HR:BOOTVER'; boot=\"$1\"",
  ...BOOT_VERSION_COMMANDS,
].join('\n');

/**
 * arthas-boot 脚本：$1 = timeout 秒数；$2 = java 路径；$3 = boot jar 路径；
 * $4 = Arthas 版本；$5 = 目标进程号；$6 = telnet 端口；$7 = 要执行的 Arthas 命令。
 * 命令放在 $7 而不是写进脚本：命令里有内部类文件名（带 $），写进脚本会被 shell 展开。
 */
const ARTHAS_BOOT_SCRIPT =
  `exec timeout "$1" "$2" ${UTF8_OPTION} -jar "$3" --use-version "$4" --select "$5" --telnet-port "$6" --http-port -1 -c "$7"`;

/**
 * 独立反编译脚本（约定 §5.5）：$1 = timeout 秒数；$2 = java 路径；
 * $3 = Arthas 版本（对应 ~/.arthas/lib/<版本>）；$4 = 上传目录；$5 = 待反编译的 class 文件。
 * classpath 里的 $HOME 由远端 bash 展开：classpath 是通过参数位传进来的，
 * 放在参数里的 $HOME 不会被展开（bash 不对参数展开的结果做二次展开）。
 * $4 既是 HrDecompile.class 所在目录，也是它建临时目录的地方：上传目录由执行命令的用户创建，
 * dump 落盘的目录属于目标 JVM 的运行用户，不一定能在它旁边建目录。
 */
const DECOMPILE_SCRIPT =
  `exec timeout "$1" "$2" ${UTF8_OPTION} -cp "$HOME/.arthas/lib/$3/arthas/arthas-core.jar:$4" HrDecompile "$5" "$4"`;

/**
 * 找 dump 落盘的 class 文件的脚本：$1 = dump 目录；$2 = 相对路径（包路径/文件名）。
 * dump 的输出里 LOCATION 一列会被终端宽度折成多行，解析不了，也不需要：
 * 落盘位置是 <dump 目录>/<ClassLoader 类名>-<hash>/<相对路径>，到目录里按相对路径找就行。
 * 只取第一个：同一个相对路径在一次 dump 里只会有一个。
 */
const FIND_DUMPED_SCRIPT = 'find "$1" -type f -path "*/$2" | head -n 1';

/**
 * 把脚本与参数包成 `bash -c '<脚本>' hr <参数…>`
 * @param {string} script - 远端脚本（内部只用 $1、$2 取参数）
 * @param {string[]} args - 传给脚本的参数
 * @returns {string} 可直接交给远端 shell 的命令
 */
const bashCommand = (script, args) =>
  [`bash -c ${shellQuote(script)}`, 'hr', ...args.map((arg) => shellQuote(arg))].join(' ');

/**
 * 探测命令
 * @param {string} javaPath - 远端 java 路径
 * @param {string} bootJarPath - arthas-boot.jar 绝对路径
 * @returns {string} 探测命令
 */
const probeCommand = (javaPath, bootJarPath) => bashCommand(PROBE_SCRIPT, [javaPath, bootJarPath]);

/**
 * 列出远端已安装的 Arthas 版本并读出 boot jar 版本号的命令
 * @param {string} bootJarPath - arthas-boot.jar 绝对路径
 * @returns {string} 命令
 */
const listVersionsCommand = (bootJarPath) => bashCommand(LIST_VERSIONS_SCRIPT, [bootJarPath]);

/**
 * arthas-boot 命令
 * @param {object} params - 参数
 * @param {string} params.javaPath - 远端 java 路径
 * @param {string} params.bootJarPath - arthas-boot.jar 绝对路径
 * @param {string} params.version - Arthas 版本（对应 ~/.arthas/lib/<版本>/arthas）
 * @param {number} params.pid - 目标进程号
 * @param {number} params.telnetPort - telnet 端口
 * @param {string} params.command - 要执行的 Arthas 命令
 * @param {number} params.timeoutSeconds - 远端 timeout 秒数
 * @returns {string} 命令
 */
const arthasBootCommand = (params) =>
  bashCommand(ARTHAS_BOOT_SCRIPT, [
    String(params.timeoutSeconds),
    params.javaPath,
    params.bootJarPath,
    params.version,
    String(params.pid),
    String(params.telnetPort),
    params.command,
  ]);

/**
 * 独立反编译命令：在远端单独起一个 JVM，用 HrDecompile 反编译指定的 class 文件
 * （刚上传的新 class，或 dump 落盘的服务器当前运行版本，两端都走这一条）
 * @param {object} params - 参数
 * @param {string} params.javaPath - 远端 java 路径
 * @param {string} params.version - Arthas 版本（对应 ~/.arthas/lib/<版本>）
 * @param {string} params.remoteDir - 上传目录（HrDecompile.class 在它的根下）
 * @param {string} params.classFilePath - 待反编译的 class 文件绝对路径
 * @param {number} params.timeoutSeconds - 远端 timeout 秒数
 * @returns {string} 命令
 */
const decompileCommand = (params) =>
  bashCommand(DECOMPILE_SCRIPT, [
    String(params.timeoutSeconds),
    params.javaPath,
    params.version,
    params.remoteDir,
    params.classFilePath,
  ]);

/**
 * Arthas 的 sc 命令：取类实际所在的 ClassLoaderHash（每次重启都会变，不能写死）
 * @param {string} className - 类全名
 * @returns {string} Arthas 命令
 */
const scCommand = (className) => `sc -d ${className}`;

/**
 * 在 Arthas 命令里引用一个文件路径：整体用单引号包起来。
 * Arthas 客户端按空白切分命令，路径里有空格就会被拆成两个参数（上传目录可以配在带空格的路径下）；
 * 单引号里的内容算一个整体，$ 原样保留。
 * 路径里有单引号、反斜杠或换行时 Arthas 的分词怎么处理没有验证过，无法保证还原成同一个路径，
 * 这时直接拒绝，不让它悄悄变成另一个文件。
 * @param {string} value - 远端文件的绝对路径
 * @returns {string} 带单引号的路径
 * @throws {Error} 路径里有无法安全表达的字符
 */
const quoteArthasPath = (value) => {
  if (value.includes("'") || value.includes('\\') || /[\r\n]/.test(value)) {
    throw new Error(`路径里有 Arthas 命令无法安全表达的字符（单引号、反斜杠或换行）：${value}`);
  }
  return `'${value}'`;
};

/**
 * Arthas 的 dump 命令：把目标进程内存里正在运行的字节码原样写到指定目录（目录不存在会自动创建）。
 * 落盘位置是 <目录>/<ClassLoader 类名>-<hash>/<包路径>/<类名>.class；
 * 匹配到接口或抽象类时，实现它的匿名类也会一并落盘，所以之后要按相对路径去找目标文件。
 * 目录带单引号：Arthas 按空白切分命令，带空格的路径不能被拆开。
 * @param {string} classLoaderHash - classLoaderHash
 * @param {string} className - 类全名
 * @param {string} dumpDir - 落盘目录的绝对路径
 * @returns {string} Arthas 命令
 * @throws {Error} 目录里有无法安全表达的字符
 */
const dumpCommand = (classLoaderHash, className, dumpDir) =>
  `dump -c ${classLoaderHash} -d ${quoteArthasPath(dumpDir)} ${className}`;

/**
 * 找 dump 落盘的 class 文件的命令
 * @param {string} dumpDir - 落盘目录的绝对路径
 * @param {string} relativePath - class 文件的相对路径（包路径/文件名）
 * @returns {string} 命令
 */
const findDumpedCommand = (dumpDir, relativePath) =>
  bashCommand(FIND_DUMPED_SCRIPT, [dumpDir, relativePath]);

/**
 * Arthas 的 retransform 命令：按 classLoaderHash 批量替换 class 文件
 * @param {string} classLoaderHash - classLoaderHash
 * @param {string[]} classPaths - 远端 class 文件的绝对路径
 * @returns {string} Arthas 命令
 * @throws {Error} 某个路径里有无法安全表达的字符
 */
const retransformCommand = (classLoaderHash, classPaths) =>
  `retransform -c ${classLoaderHash} ${classPaths.map(quoteArthasPath).join(' ')}`;

module.exports = {
  ARTHAS_TIMEOUT_SECONDS,
  PROBE_SCRIPT,
  ARTHAS_BOOT_SCRIPT,
  DECOMPILE_SCRIPT,
  bashCommand,
  probeCommand,
  listVersionsCommand,
  arthasBootCommand,
  decompileCommand,
  scCommand,
  dumpCommand,
  findDumpedCommand,
  retransformCommand,
};
