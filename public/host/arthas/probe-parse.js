/**
 * @file 远端环境探测输出的解析（CommonJS，preload 侧纯函数模块）
 *
 * 探测命令见实施约定 §5.2：一条只读命令先跑 ps，再依次打印 HR 前缀的标记与对应结果，
 * 最后一个标记是 HR:END。这里按标记切段解析，ps 段单独解析成进程列表。
 *
 * 与同目录的 parse.js 分开：那边解析的是 arthas-boot 的命令输出，这边解析的是探测命令的输出，
 * 两者的清洗规则不一样（ps 段的行尾不能去空格——命令行的空格是有意义的）。
 */

/**
 * 探测到的 java 进程（结构见 src/types/probe.ts 的 ProbeProcess）
 * @typedef {object} ParsedProcess
 * @property {number} pid
 * @property {string} user
 * @property {string} command
 * @property {string} startedAt
 */

/**
 * 远端环境信息（结构见 src/types/probe.ts 的 ServerEnvInfo）
 * @typedef {object} ParsedEnv
 * @property {string | null} javaVersion
 * @property {string[]} arthasVersions
 * @property {boolean} bootJarExists
 * @property {number | null} bootJarMajorVersion
 * @property {boolean} hasUnzip
 * @property {boolean} hasJar
 */

/**
 * 探测输出的解析结果
 * @typedef {object} ParsedProbe
 * @property {ParsedProcess[]} processes
 * @property {ParsedEnv} env
 */

/**
 * ps 行：pid、user、lstart（星期 月 日 时:分:秒 年）、其余是命令行。
 * lstart 的日数可能只占一位（locale 里写成「Nov  7」，两个空格），所以不能按固定宽度切。
 * 行首允许空白：pid 列是右对齐的，列宽等于这次输出里最大的 pid 的位数，
 * pid 比它短的进程行首会有前导空格——不允许的话这些进程被整行丢掉，真实服务器上漏的就是目标节点。
 * @type {RegExp}
 */
const PS_LINE = /^[ \t]*(\d+)[ \t]+(\S+)[ \t]+(\S+[ \t]+\S{3}[ \t]+\d{1,2}[ \t]+\d{1,2}:\d{2}:\d{2}[ \t]+\d{4})[ \t]+(.*)$/;

/**
 * 探测输出的分段标记（实施约定 §5.2）。
 * HR:BOOTVER 是为契约里的 bootJarMajorVersion 追加的：§5.2 的命令没有这一段，
 * 而 ServerEnvInfo 要求给出 boot jar 的大版本，取不到时按契约返回 null。
 */
const PROBE_MARKERS = Object.freeze([
  '@@HR:JAVA',
  '@@HR:LIB',
  '@@HR:BOOT',
  '@@HR:UNZIP',
  '@@HR:JAR',
  '@@HR:BOOTVER',
  '@@HR:END',
]);

/**
 * 解析 ps 输出的进程行，只保留命令行里含 java 的
 * @param {string} text - ps 段的内容
 * @returns {ParsedProcess[]} 进程列表
 */
const parsePsProcesses = (text) => {
  /** @type {ParsedProcess[]} */
  const processes = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const match = PS_LINE.exec(line);
    if (match === null) continue;
    const command = match[4].trim();
    // 只返回命令行含 java 的进程（实施约定 §5.2）
    if (!command.includes('java')) continue;
    // 探测命令自己也会出现在 ps 里（su 与 bash 两行，命令行里带着 @@HR: 标记），
    // 它们不是目标进程：排除掉，免得混进「该机的 java 进程」清单误导用户
    if (command.includes('@@HR:')) continue;
    processes.push({ pid: Number(match[1]), user: match[2], command, startedAt: match[3] });
  }
  return processes;
};

/**
 * 解析 java -version 的输出，取版本号（1.8.0_332 这种）。
 * 逐行找带 version "..." 的那一行：第一行可能是 Picked up JAVA_TOOL_OPTIONS，不能只看第一行。
 * @param {string} text - java -version 的输出
 * @returns {string | null} 版本号；取不到时返回 null
 */
const parseJavaVersion = (text) => {
  for (const line of text.split('\n')) {
    const match = /version[ \t]+"([^"]+)"/.exec(line);
    if (match !== null) return match[1];
  }
  return null;
};

/**
 * 解析 ~/.arthas/lib 的目录列表，只保留形如 x.y.z 的版本名
 * @param {string} text - ls 的输出
 * @returns {string[]} 版本列表
 */
const parseArthasVersions = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\d+\.\d+(\.\d+)*$/.test(line));

/**
 * 比较两个版本号（按数字分段比，不是按字符串比：3.10.0 比 3.9.0 新）
 * @param {string} left - 左边的版本号
 * @param {string} right - 右边的版本号
 * @returns {number} 大于 0 表示 left 更新，小于 0 表示 right 更新，相等返回 0
 */
const compareVersions = (left, right) => {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index] ?? 0;
    const b = rightParts[index] ?? 0;
    if (a !== b) return a > b ? 1 : -1;
  }
  return 0;
};

/**
 * 取版本列表里最高的那个
 * @param {string[]} versions - 版本列表
 * @returns {string | null} 最高版本；列表为空时返回 null
 */
const latestVersionOf = (versions) => {
  if (versions.length === 0) return null;
  return versions.slice().sort(compareVersions)[versions.length - 1];
};

/**
 * 解析 boot jar 里读到的版本号，取其大版本（3 或 4）。
 * 只认以 Implementation-Version 或 version 开头的行，避免把 manifest 里别的数字当成版本。
 * @param {string} text - 读到的 manifest / pom.properties 内容
 * @returns {number | null} 大版本号；读不到时返回 null
 */
const parseBootJarMajorVersion = (text) => {
  for (const line of text.split('\n')) {
    const match = /^(?:Implementation-Version|version)[:=][ \t]*(\d+)\.\d+/.exec(line.trim());
    if (match !== null) return Number(match[1]);
  }
  return null;
};

/**
 * 解析「已装版本列表 + boot jar 版本号」命令的输出（remote-script.js 的 listVersionsCommand）。
 * 输出按 LIB 与 BOOTVER 两个 HR 前缀标记分段；一个标记都没有时整段都当作版本列表
 * （旧格式的应答，或远端 shell 把标记行吞了的情况），这时 boot jar 的大版本按取不到处理。
 * @param {string} raw - 命令的完整输出
 * @returns {{versions: string[], bootMajor: number | null}} 已装版本与 boot jar 的大版本
 */
const parseLibAndBoot = (raw) => {
  const lines = raw.replace(/\r/g, '').split('\n');
  const libIndex = lines.findIndex((line) => line.trim() === '@@HR:LIB');
  const bootIndex = lines.findIndex((line) => line.trim() === '@@HR:BOOTVER');
  const libEnd = bootIndex < 0 ? lines.length : bootIndex;
  const libText = libIndex < 0 ? raw : lines.slice(libIndex + 1, libEnd).join('\n');
  const bootText = bootIndex < 0 ? '' : lines.slice(bootIndex + 1).join('\n');
  return { versions: parseArthasVersions(libText), bootMajor: parseBootJarMajorVersion(bootText) };
};

/**
 * 解析探测命令的输出（按 HR 前缀的标记切段）
 * @param {string} raw - 探测命令的完整输出
 * @returns {ParsedProbe | null} 解析结果；缺少标记时返回 null（说明输出不完整）
 */
const parseProbeOutput = (raw) => {
  const lines = raw.replace(/\r/g, '').split('\n');
  /** @type {Map<string, number>} */
  const markerIndex = new Map();
  lines.forEach((line, index) => {
    const key = line.trim();
    if (PROBE_MARKERS.includes(key) && !markerIndex.has(key)) markerIndex.set(key, index);
  });
  const javaIndex = markerIndex.get('@@HR:JAVA');
  if (javaIndex === undefined || !markerIndex.has('@@HR:END')) return null;

  /**
   * 取某个标记之后、下一个存在的标记之前的内容
   * @param {string} marker - 起始标记
   * @returns {string | null} 内容；起始标记不存在时返回 null
   */
  const sectionAfter = (marker) => {
    const start = markerIndex.get(marker);
    if (start === undefined) return null;
    const order = PROBE_MARKERS.indexOf(marker);
    for (let index = order + 1; index < PROBE_MARKERS.length; index += 1) {
      const end = markerIndex.get(PROBE_MARKERS[index]);
      if (end !== undefined) return lines.slice(start + 1, end).join('\n');
    }
    return lines.slice(start + 1).join('\n');
  };

  const javaSection = sectionAfter('@@HR:JAVA') ?? '';
  const libSection = sectionAfter('@@HR:LIB') ?? '';
  const bootSection = sectionAfter('@@HR:BOOT') ?? '';
  const unzipSection = sectionAfter('@@HR:UNZIP') ?? '';
  const jarSection = sectionAfter('@@HR:JAR') ?? '';
  const bootVerSection = sectionAfter('@@HR:BOOTVER') ?? '';

  return {
    processes: parsePsProcesses(lines.slice(0, javaIndex).join('\n')),
    env: {
      javaVersion: parseJavaVersion(javaSection),
      arthasVersions: parseArthasVersions(libSection),
      bootJarExists: bootSection.trim() === 'yes',
      bootJarMajorVersion: parseBootJarMajorVersion(bootVerSection),
      hasUnzip: unzipSection.trim() === 'yes',
      hasJar: jarSection.trim() === 'yes',
    },
  };
};

module.exports = {
  PROBE_MARKERS,
  parsePsProcesses,
  parseJavaVersion,
  parseArthasVersions,
  compareVersions,
  latestVersionOf,
  parseBootJarMajorVersion,
  parseLibAndBoot,
  parseProbeOutput,
};
