/**
 * @file Arthas 命令输出解析（CommonJS，preload 侧纯函数模块）
 *
 * 只做「文本 → 数据」的转换：不连服务器、不读文件、不改入参、不碰全局状态。
 * 解析依据是 2026-12-02 用 Arthas 3.7.3 官方包实测采集的真实输出
 * （discuss/java-hot-reload-samples/arthas-output/），单测直接读那些样本。
 *
 * 反复做的三件清洗：
 * 1. 去 ANSI 颜色码：Arthas 客户端会给输出上色（样本里的 \u001b[1;31m 之类）；
 * 2. 去 \r：远端是 pty 时行尾是 CRLF；
 * 3. 去行尾补齐的空格：客户端按 80 列渲染，命令输出里的长行不会被折断
 *    （实测 120 列的源码行原样输出），被折断的只有回显的命令行。
 *
 * 远端环境探测的解析在同目录的 probe-parse.js（按 HR 前缀的标记切段，与命令输出解析是两回事）。
 */

/**
 * sc -d 的解析结果
 * @typedef {object} ParsedSc
 * @property {boolean} loaded 类是否已被加载（没有 classLoaderHash 行就是没加载）
 * @property {string[]} hashes 出现过的 classLoaderHash（按出现顺序，可能有多个不同的）
 * @property {number | null} rowCount Affect(row-cnt:N) 里的 N
 */

/**
 * retransform 的解析结果
 * @typedef {object} ParsedRetransform
 * @property {boolean} ok
 * @property {number | null} size 成功时替换的 class 文件数
 * @property {string | null} error 失败原因
 * @property {string} message 给日志看的一行摘要
 * @property {string} lastLine 最后一个非空行；NodeResult.message 按契约只保留这一行
 */

/**
 * 端口冲突的解析结果
 * @typedef {object} ParsedPortConflict
 * @property {number} port 被占用的端口
 * @property {number} usedByPid 占用端口的进程号
 * @property {number} targetPid 本次想连的目标进程号
 */

/** ANSI 颜色码：形如 \u001b[1;31m */
const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g;

/** 回显行与提示符：[arthas@93015]$ sc -d demo.MathGame | plaintext */
const PROMPT_LINE = /^\[arthas@(\d+)\]\$\s?(.*)$/;

/** sc -d 输出里的 classLoaderHash 行 */
const HASH_LINE = /^[ \t]*classLoaderHash[ \t]+(\S+)[ \t]*$/gm;

/**
 * Affect(row-cnt:N) 行（只看一行是不是它）。
 * 不带 g 标志：带 g 的正则用 test() 时 lastIndex 会跨调用残留，下一次判断就从上一行的中间开始找，
 * 把 Affect 行当成命令输出收进去。
 */
const AFFECT_LINE = /^Affect\(row-cnt:(\d+)\)/;

/** Affect(row-cnt:N) 行（从整段输出里取全部匹配，给 matchAll 用，必须带 g） */
const AFFECT_LINES = /^Affect\(row-cnt:(\d+)\)/gm;

/** retransform 成功输出（整行，用于给界面看的一行摘要） */
const RETRANSFORM_SUCCESS = /^(.*retransform success,[ \t]*size:[ \t]*(\d+).*)$/m;

/** retransform 失败输出 */
const RETRANSFORM_ERROR = /retransform error![ \t]*(.*)/;

/** 端口冲突提示 */
const PORT_CONFLICT = /The telnet port (\d+) is used by process (\d+) instead of target process (\d+)/;

/** --select 匹配不到进程时 arthas-boot 的交互提示 */
const SELECT_FAILURE = /Found existing java process, please choose one/;

/** 目标进程已在监听该端口时的快路径提示 */
const ATTACH_SKIP = /The target process already listen port (\d+), skip attach\./;

/** arthas-boot 自己的版本号 */
const BOOT_VERSION = /arthas-boot version:[ \t]*(\S+)/;

/**
 * jad 失败时的提示：这时命令输出整段就是这一行，没有源码。
 * 文案取自 Arthas 3.7.3 的 JadCommand（经 CommandProcess.end(int, String) 打印）：反编译失败、找不到类、
 * 处理出错、匹配到多个类四种。arthas-boot 的退出码这时仍是 0，只能靠输出认出来。
 */
const JAD_FAILURE_PREFIXES = Object.freeze([
  'jad: fail to decompile class:',
  'No class found for:',
  'processing error',
  'Found more than one class for:',
]);

/** 反编译不出源码时 Decompiler 返回的字面量（内容是 "null" 的字符串），jad 把它原样打出来 */
const JAD_EMPTY_OUTPUT = Object.freeze(['null', 'unknown']);

/**
 * 去掉 ANSI 颜色码与 \r
 * @param {string} text - 原始文本
 * @returns {string} 清洗后的文本
 */
const stripAnsi = (text) => text.replace(ANSI_PATTERN, '').replace(/\r/g, '');

/**
 * 去掉每行末尾补齐的空格与制表符
 * @param {string} text - 文本
 * @returns {string} 逐行清理后的文本
 */
const trimLineEnds = (text) =>
  text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');

/**
 * 归一化 Arthas 输出：去 ANSI、去 \r、去行尾空白
 * @param {string} text - 原始输出
 * @returns {string} 归一化后的输出
 */
const normalize = (text) => trimLineEnds(stripAnsi(text));

/**
 * 取文本里最后一个非空行（失败时给界面看的原因通常在最后一行）
 * @param {string} text - 文本
 * @returns {string} 最后一个非空行；没有非空行时返回空串
 */
const lastLineOf = (text) => {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  return lines.length === 0 ? '' : lines[lines.length - 1].trim();
};

/**
 * 取命令输出：从回显行 `[arthas@<pid>]$ <命令>` 之后开始，
 * 到 `Affect(row-cnt:…)` 行或下一个 `[arthas@<pid>]$` 提示符为止（实施约定 §5.3）
 * @param {string} raw - arthas-boot 的完整输出
 * @returns {string | null} 命令输出；没有回显行时返回 null（说明 arthas-boot 自己就失败了）
 */
const extractCommandOutput = (raw) => {
  const lines = normalize(raw).split('\n');
  const echoIndex = lines.findIndex((line) => {
    const match = PROMPT_LINE.exec(line);
    return match !== null && match[2].trim() !== '';
  });
  if (echoIndex < 0) return null;
  /** @type {string[]} */
  const collected = [];
  for (let index = echoIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (AFFECT_LINE.test(line)) break;
    if (PROMPT_LINE.test(line)) break;
    collected.push(line);
  }
  // 末尾的空行是 Arthas 自己补的，不算输出内容
  while (collected.length > 0 && collected[collected.length - 1].trim() === '') collected.pop();
  return collected.join('\n');
};

/**
 * 取出 sc -d 输出里的 classLoaderHash（可能有多个不同的）
 * @param {string} output - 命令输出
 * @returns {string[]} 按出现顺序排列的 hash
 */
const parseClassLoaderHashes = (output) => {
  const hashes = [...output.matchAll(HASH_LINE)].map((match) => match[1]);
  // 同一个类可能在多段输出里重复列出同一个 hash；只有「不同 hash」才需要警告并取第一个。
  return [...new Set(hashes)];
};

/**
 * 解析 sc -d 的结果。
 * 入参是 arthas-boot 的完整输出：classLoaderHash 行在命令输出里，
 * 而 Affect(row-cnt:N) 行紧跟在命令输出之后（被 extractCommandOutput 截掉），只能从完整输出里取。
 * @param {string} output - arthas-boot 的完整输出
 * @returns {ParsedSc} 解析结果
 */
const parseScResult = (output) => {
  const hashes = parseClassLoaderHashes(output);
  const rowCounts = [...output.matchAll(AFFECT_LINES)];
  return {
    loaded: hashes.length > 0,
    hashes,
    rowCount: rowCounts.length === 0 ? null : Number(rowCounts[0][1]),
  };
};

/**
 * 解析 retransform 的结果（退出码不可信，只能看输出）
 * @param {string} output - 命令输出
 * @returns {ParsedRetransform} 解析结果
 */
const parseRetransformResult = (output) => {
  const lastLine = lastLineOf(output);
  const success = RETRANSFORM_SUCCESS.exec(output);
  if (success !== null) {
    return {
      ok: true,
      size: Number(success[2]),
      error: null,
      message: success[1].trim(),
      lastLine: lastLine === '' ? success[1].trim() : lastLine,
    };
  }
  const failure = RETRANSFORM_ERROR.exec(output);
  if (failure !== null) {
    return {
      ok: false,
      size: null,
      error: failure[1].trim(),
      message: failure[0].trim(),
      lastLine: lastLine === '' ? failure[0].trim() : lastLine,
    };
  }
  const fallback = lastLine === '' ? 'Arthas 没有返回 retransform 结果' : lastLine;
  return { ok: false, size: null, error: fallback, message: fallback, lastLine: fallback };
};

/**
 * 解析端口冲突提示
 * @param {string} output - arthas-boot 的完整输出
 * @returns {ParsedPortConflict | null} 冲突信息；没有冲突时返回 null
 */
const parsePortConflict = (output) => {
  const match = PORT_CONFLICT.exec(output);
  if (match === null) return null;
  return { port: Number(match[1]), usedByPid: Number(match[2]), targetPid: Number(match[3]) };
};

/**
 * 是否是「--select 匹配不到进程」的失败
 * @param {string} output - arthas-boot 的完整输出
 * @returns {boolean} 是则返回 true
 */
const parseSelectFailure = (output) => SELECT_FAILURE.test(output);

/**
 * 解析「目标进程已在监听该端口」的快路径提示
 * @param {string} output - arthas-boot 的完整输出
 * @returns {number | null} 端口号；没有该提示时返回 null
 */
const parseAttachSkipPort = (output) => {
  const match = ATTACH_SKIP.exec(output);
  return match === null ? null : Number(match[1]);
};

/**
 * 解析 arthas-boot 自己的版本号
 * @param {string} output - arthas-boot 的完整输出
 * @returns {string | null} 版本号；取不到时返回 null
 */
const parseBootVersion = (output) => {
  const match = BOOT_VERSION.exec(output);
  return match === null ? null : match[1];
};

/**
 * 解析 jad 的命令输出，认出「失败提示」而不是源码
 * 失败时整段输出就是提示那一行，所以只看第一个非空行是不是以已知的失败前缀开头。
 * @param {string} output - jad 的命令输出（已归一化）
 * @returns {string | null} 失败原因；输出是源码时返回 null
 */
const parseJadFailure = (output) => {
  const trimmed = output.trim();
  if (trimmed === '') return 'jad 没有输出任何内容';
  if (JAD_EMPTY_OUTPUT.includes(trimmed)) return `jad 没有反编译出源码（输出只有「${trimmed}」）`;
  const firstLine = /** @type {string} */ (trimmed.split('\n')[0]).trim();
  const hit = JAD_FAILURE_PREFIXES.find((prefix) => firstLine.startsWith(prefix));
  return hit === undefined ? null : firstLine;
};

/**
 * 归一化反编译出来的源码：去 \r、ANSI、行尾空格，并裁掉首尾空行
 * 两端都用同一个反编译器（jad 与 HrDecompile），格式差异会相互抵消，剩下的就是真实改动
 * @param {string} text - 反编译输出
 * @returns {string} 归一化后的源码
 */
const normalizeSource = (text) => {
  const lines = trimLineEnds(stripAnsi(text)).split('\n');
  while (lines.length > 0 && lines[0].trim() === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.join('\n');
};

module.exports = {
  stripAnsi,
  trimLineEnds,
  normalize,
  lastLineOf,
  extractCommandOutput,
  parseClassLoaderHashes,
  parseScResult,
  parseRetransformResult,
  parsePortConflict,
  parseSelectFailure,
  parseAttachSkipPort,
  parseBootVersion,
  parseJadFailure,
  normalizeSource,
};
