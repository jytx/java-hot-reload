/**
 * @file 远端 Arthas 操作（CommonJS，preload 侧）：探测、sc、jad、独立反编译、retransform、端口顺延
 *
 * 行为以实施约定 §5.2 / §5.3 / §5.6 为准：
 * - 探测：一条只读命令拿到 ps 与各项环境标记（命令构造在 remote-script.js，解析在 probe-parse.js）；
 * - sc：取类实际所在的 classLoaderHash（每次重启都会变，不能写死）；
 * - jad：取内存里正在运行的字节码并反编译成源码（生产确认框的「服务器当前版本」）；
 * - 独立反编译：在远端单独起一个 JVM 用 HrDecompile 反编译上传的新 class（「本地新版本」）；
 * - retransform：按 classLoaderHash 批量替换 class 文件；
 * - 端口顺延：telnet 端口被别的进程占用时端口加 1 重试。
 *
 * 解析一律交给同目录的 parse.js（纯函数），这里只负责「发命令、拿输出、判成败」。
 */

const { execWithClient, withTempConnection } = require('../ssh/exec-channel.js');
const parse = require('./parse.js');
const probeParse = require('./probe-parse.js');
const remoteScript = require('./remote-script.js');

/** 探测命令的超时（毫秒） */
const PROBE_TIMEOUT_MS = 60000;

/** 列出远端 Arthas 版本的超时（毫秒） */
const VERSION_TIMEOUT_MS = 30000;

/** telnet 端口冲突时的重试次数：端口加 1 重试，最多 3 次 */
const MAX_PORT_RETRIES = 3;

/**
 * Arthas 目标节点的参数
 * @typedef {object} ArthasTarget
 * @property {string} javaPath 远端 java 路径
 * @property {string} bootJarPath arthas-boot.jar 绝对路径
 * @property {string} version Arthas 版本（对应 ~/.arthas/lib/<版本>/arthas）
 * @property {number} pid 目标进程号
 * @property {number} telnetPort telnet 端口
 * @property {number} timeoutMs 本地 exec 的超时上限（毫秒）
 * @property {(output: string) => void} onOutput 拿到命令输出时的回调（界面上的「完整输出见下方日志」靠它）
 */

/**
 * 一条 arthas-boot 命令的执行结果
 * @typedef {object} ArthasExecResult
 * @property {string} stdout 标准输出
 * @property {string} stderr 标准错误
 * @property {number} code 退出码（不可信：retransform 失败时也是 0）
 * @property {number} telnetPort 实际用的端口
 */

/**
 * 独立反编译的参数
 * @typedef {object} DecompileParams
 * @property {string} javaPath 远端 java 路径
 * @property {string} version Arthas 版本
 * @property {string} remoteDir 上传目录
 * @property {string} classFilePath 待反编译的 class 文件绝对路径
 * @property {number} timeoutMs 本地 exec 的超时上限（毫秒）
 */

/**
 * 从 arthas-boot 的输出里判断失败原因
 * @param {string} output - 完整输出（stdout 与 stderr 拼起来）
 * @returns {string} 给界面看的原因
 */
const arthasFailureOf = (output) => {
  if (parse.parseSelectFailure(output)) {
    return '目标进程不存在，arthas-boot 匹配不到该 PID';
  }
  const conflict = parse.parsePortConflict(output);
  if (conflict !== null) {
    return `telnet 端口 ${conflict.port} 被进程 ${conflict.usedByPid} 占用`;
  }
  const last = parse.lastLineOf(output);
  return last === '' ? 'arthas-boot 没有返回结果' : last;
};

/**
 * 探测结果（结构见 src/types/probe.ts 的 ProbeResult）
 * @typedef {{ ok: true, processes: import('./probe-parse.js').ParsedProcess[], env: import('./probe-parse.js').ParsedEnv }
 *   | { ok: false, error: string }} ProbeOutcome
 */

/**
 * 只读探测：进程列表 + java / arthas / boot jar / unzip
 * @param {import('../ssh/ssh-config.js').ServerConfigLike & {javaPath: string, bootJarPath: string}} server - 服务器配置
 * @returns {Promise<ProbeOutcome>} 探测结果
 */
const probe = async (server) => {
  try {
    const result = await withTempConnection(
      server,
      (client) =>
        execWithClient(
          client,
          remoteScript.probeCommand(server.javaPath, server.bootJarPath),
          PROBE_TIMEOUT_MS,
        ),
      PROBE_TIMEOUT_MS,
    );
    const parsed = probeParse.parseProbeOutput(result.stdout);
    if (parsed === null) {
      return { ok: false, error: '探测输出不完整（缺少 @@HR:END 标记）' };
    }
    return { ok: true, processes: parsed.processes, env: parsed.env };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

/**
 * 取这次要用的 Arthas 版本：服务器配置里指定了就用它，没指定就取登录用户已装的、与 boot jar 同大版本的最高版本。
 * 无论哪种情况都先确认版本目录真实存在，避免 boot 因目录缺失转去联网下载。
 * 按 boot jar 的大版本挑：3.x 的 boot 只认 3.x 的库（对 --use-version 有大版本硬校验），
 * 不挑的话装了 4.x 的机器上会选到 4.x，boot 启动即失败。
 * @param {import('../ssh/exec.js').SshClient} client - 已 ready 的 Client
 * @param {{arthasVersion: string, bootJarPath: string}} server - 服务器配置
 * @returns {Promise<string>} Arthas 版本
 */
const resolveArthasVersion = async (client, server) => {
  const result = await execWithClient(
    client,
    remoteScript.listVersionsCommand(server.bootJarPath),
    VERSION_TIMEOUT_MS,
  );
  const { versions, bootMajor } = probeParse.parseLibAndBoot(result.stdout);
  if (server.arthasVersion !== '') {
    if (!versions.includes(server.arthasVersion)) {
      throw new Error(
        `该服务器未安装 Arthas 版本 ${server.arthasVersion}，请到「Arthas」页安装后再执行`,
      );
    }
    return server.arthasVersion;
  }
  if (versions.length === 0) {
    throw new Error('该服务器没有安装任何 Arthas 版本，请到「Arthas」页安装后再执行');
  }
  // 读得到 boot jar 的大版本就只在同大版本里挑；读不到（服务器上没有 unzip 等）才退回取最高版本
  if (bootMajor !== null) {
    const sameMajor = versions.filter((version) => Number.parseInt(version, 10) === bootMajor);
    const latest = probeParse.latestVersionOf(sameMajor);
    if (latest !== null) return latest;
    throw new Error(
      `该服务器已装的 Arthas（${versions.join('、')}）都与 boot jar 的 ${bootMajor}.x 不是同一个大版本，` +
        `请到「Arthas」页安装 ${bootMajor}.x 的版本后再执行`,
    );
  }
  return /** @type {string} */ (probeParse.latestVersionOf(versions));
};

/**
 * 在目标节点上执行一条 Arthas 命令；telnet 端口被占用时端口加 1 重试
 * @param {import('../ssh/exec.js').SshClient} client - 已 ready 的 Client
 * @param {ArthasTarget} target - 目标节点
 * @param {string} command - 要执行的 Arthas 命令
 * @returns {Promise<ArthasExecResult>} 执行结果
 */
const runArthasCommand = async (client, target, command) => {
  let port = target.telnetPort;
  for (let attempt = 0; attempt <= MAX_PORT_RETRIES; attempt += 1) {
    const remoteCommand = remoteScript.arthasBootCommand({
      javaPath: target.javaPath,
      bootJarPath: target.bootJarPath,
      version: target.version,
      pid: target.pid,
      telnetPort: port,
      command,
      timeoutSeconds: remoteScript.ARTHAS_TIMEOUT_SECONDS,
    });
    const result = await execWithClient(client, remoteCommand, target.timeoutMs);
    // 把命令输出交回去：界面结果条上的「完整输出见下方日志」靠它
    const output = parse.extractCommandOutput(result.stdout);
    target.onOutput(output === null ? parse.normalize(result.stdout) : output);
    const conflict = parse.parsePortConflict(`${result.stdout}\n${result.stderr}`);
    if (conflict === null) {
      return { stdout: result.stdout, stderr: result.stderr, code: result.code, telnetPort: port };
    }
    // 端口被别的进程占用：端口加 1 再试
    port += 1;
  }
  throw new Error(`telnet 端口 ${target.telnetPort} 起连续 ${MAX_PORT_RETRIES + 1} 次都被占用`);
};

/**
 * 取类实际所在的 classLoaderHash
 * @param {import('../ssh/exec.js').SshClient} client - 已 ready 的 Client
 * @param {ArthasTarget} target - 目标节点
 * @param {string} className - 类全名
 * @returns {Promise<{hash: string, hashes: string[]}>} hash 与出现过的全部 hash
 */
const fetchClassLoaderHash = async (client, target, className) => {
  const result = await runArthasCommand(client, target, remoteScript.scCommand(className));
  const commandOutput = parse.extractCommandOutput(result.stdout);
  if (commandOutput === null) {
    throw new Error(arthasFailureOf(`${result.stdout}\n${result.stderr}`));
  }
  // row-cnt 行紧跟在命令输出之后，只能从完整输出里取
  const sc = parse.parseScResult(result.stdout);
  if (!sc.loaded) {
    throw new Error(`类 ${className} 未被加载（sc -d 没有返回 classLoaderHash）`);
  }
  return { hash: sc.hashes[0], hashes: sc.hashes };
};

/**
 * 用 jad 取目标进程当前正在运行的源码（生产确认框的「服务器当前版本」）
 * jad 失败时 arthas-boot 的退出码仍是 0，提示文字混在命令输出里：不认出来就会把报错当成源码，
 * 确认框里「服务器当前版本」显示的是一句报错，还被标成取差异成功。
 * @param {import('../ssh/exec.js').SshClient} client - 已 ready 的 Client
 * @param {ArthasTarget} target - 目标节点
 * @param {string} className - 类全名
 * @param {string} classLoaderHash - classLoaderHash
 * @returns {Promise<string>} 反编译出来的源码
 * @throws {Error} arthas-boot 自己失败，或 jad 给出了失败提示
 */
const jadSource = async (client, target, className, classLoaderHash) => {
  const result = await runArthasCommand(
    client,
    target,
    remoteScript.jadCommand(classLoaderHash, className),
  );
  const output = parse.extractCommandOutput(result.stdout);
  if (output === null) {
    throw new Error(arthasFailureOf(`${result.stdout}\n${result.stderr}`));
  }
  const failure = parse.parseJadFailure(output);
  if (failure !== null) throw new Error(`jad 反编译失败：${failure}`);
  return parse.normalizeSource(output);
};

/**
 * 独立反编译：在远端单独起一个 JVM，用 HrDecompile 反编译上传目录里的新 class
 * @param {import('../ssh/exec.js').SshClient} client - 已 ready 的 Client
 * @param {DecompileParams} params - 参数
 * @returns {Promise<string>} 反编译出来的源码
 */
const decompileClass = async (client, params) => {
  const command = remoteScript.decompileCommand({
    javaPath: params.javaPath,
    version: params.version,
    remoteDir: params.remoteDir,
    classFilePath: params.classFilePath,
    timeoutSeconds: remoteScript.ARTHAS_TIMEOUT_SECONDS,
  });
  const result = await execWithClient(client, command, params.timeoutMs);
  if (result.code !== 0) {
    const reason = result.stderr.trim() === '' ? result.stdout.trim() : result.stderr.trim();
    throw new Error(
      `独立反编译失败（退出码 ${result.code}）${reason === '' ? '' : `：${reason}`}`,
    );
  }
  return parse.normalizeSource(result.stdout);
};

/**
 * 批量替换 class 文件
 * @param {import('../ssh/exec.js').SshClient} client - 已 ready 的 Client
 * @param {ArthasTarget} target - 目标节点
 * @param {string} classLoaderHash - classLoaderHash
 * @param {string[]} classPaths - 远端 class 文件的绝对路径
 * @returns {Promise<import('./parse.js').ParsedRetransform>} 替换结果
 */
const retransformClass = async (client, target, classLoaderHash, classPaths) => {
  const result = await runArthasCommand(
    client,
    target,
    remoteScript.retransformCommand(classLoaderHash, classPaths),
  );
  const output = parse.extractCommandOutput(result.stdout);
  if (output === null) {
    throw new Error(arthasFailureOf(`${result.stdout}\n${result.stderr}`));
  }
  return parse.parseRetransformResult(output);
};

module.exports = {
  PROBE_TIMEOUT_MS,
  VERSION_TIMEOUT_MS,
  MAX_PORT_RETRIES,
  arthasFailureOf,
  probe,
  resolveArthasVersion,
  runArthasCommand,
  fetchClassLoaderHash,
  jadSource,
  decompileClass,
  retransformClass,
};
