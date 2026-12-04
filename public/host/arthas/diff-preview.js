/**
 * @file 生产环境的差异预览（CommonJS，preload 侧）：对每个生产节点、每个类取「服务器当前运行版本 vs 本地新编译版本」
 *
 * 从 remote-deploy.js 拆出：上传与取差异是链路里前后两步（实施约定 §3.1 的第 4、5 步），各自成段。
 * 差异的口径（约定 §5.6）：
 * - 同一台生产服务器只取第一个选中节点；
 * - 每个类各取一次：sc 取这个类的 classLoaderHash，dump 把内存里正在运行的字节码落盘，
 *   再用 HrDecompile 在远端单独起一个 JVM，分别反编译落盘的当前版本与刚上传的新 class。
 *   两端走同一个入口、同一份 arthas-core.jar，格式差异相互抵消，逐行 diff 只剩真实改动；
 * - 失败不阻断：记在这个类这条差异的 error 上，确认框里写明原因，其余类照常。
 */

const { withTempConnection, remoteDirNameOf } = require('../ssh/exec-channel.js');
const arthasRemote = require('./arthas-remote.js');
const { remoteRelativePathOf, simpleNameOf } = require('./class-files.js');

/** 取一个类的差异（sc + dump + 两次独立反编译）的超时上限（毫秒）；一次取多个类时按类数放大 */
const DIFF_TIMEOUT_MS = 300000;

/**
 * dump 落盘目录的父目录。落盘的文件由目标 JVM 的运行用户写出，它不一定能往上传目录里写
 * （批次目录属于执行命令的用户），/tmp 则人人可写。目录名带时间戳与随机后缀，每次取差异独占一个。
 */
const DUMP_PARENT_DIR = '/tmp';

/**
 * 目标节点（结构见 src/types/run.ts 的 TargetProcess）
 * @typedef {object} TargetLike
 * @property {string} serverId
 * @property {string} serverName
 * @property {number} pid
 * @property {number} telnetPort
 */

/**
 * 一个类在一个节点上的差异源（结构见 src/types/run.ts 的 DiffSource，这里不带服务器信息）
 * @typedef {object} ClassDiffLike
 * @property {string} className
 * @property {boolean} ok
 * @property {string | null} error
 * @property {string} oldSource
 * @property {string} newSource
 */

/**
 * 取差异
 * @typedef {object} DiffParams
 * @property {TargetLike[]} previewNodes 需要取差异的节点
 * @property {Map<string, import('./remote-deploy.js').ServerLike>} servers serverId → 服务器配置
 * @property {Record<string, string>} remoteDirs serverId → 远端目录
 * @property {string[]} classNames 要取差异的类全名
 * @property {(level: 'info' | 'ok' | 'warn' | 'error', text: string) => void} onLog 日志回调
 */

/**
 * 错误的文案
 * @param {unknown} err - 抛出的异常
 * @returns {string} 给界面看的原因
 */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * 一个类都没取到差异：连接建立不了、配置缺失这类「整个节点都做不了」的原因，每个类记同一条
 * @param {string[]} classNames - 要取差异的类全名
 * @param {string} error - 原因
 * @returns {ClassDiffLike[]} 每个类一条失败的差异源
 */
const failedClassDiffsOf = (classNames, error) =>
  classNames.map((className) => ({ className, ok: false, error, oldSource: '', newSource: '' }));

/**
 * 在一条已就绪的连接上，对一个节点逐类取差异
 * @param {import('../ssh/exec.js').SshClient} client - 已 ready 的 Client
 * @param {{server: import('./remote-deploy.js').ServerLike, node: TargetLike, remoteDir: string}} context - 节点与上传目录
 * @param {string[]} classNames - 要取差异的类全名
 * @returns {Promise<ClassDiffLike[]>} 每个类一条差异源
 */
const classDiffsOn = async (client, context, classNames) => {
  const { server, node, remoteDir } = context;
  const version = await arthasRemote.resolveArthasVersion(client, server);
  const target = {
    javaPath: server.javaPath,
    bootJarPath: server.bootJarPath,
    version,
    pid: node.pid,
    telnetPort: node.telnetPort,
    timeoutMs: arthasRemote.COMMAND_TIMEOUT_MS,
    // 取差异时的命令输出不进日志：dump 的输出是一张带落盘路径的表，进日志没有意义
    onOutput: () => {},
  };
  const dumpDir = `${DUMP_PARENT_DIR}/${remoteDirNameOf('hr-dump', new Date())}`;
  // 两端走同一条命令、同一份 arthas-core.jar，只差 class 文件的路径
  /**
   * @param {string} classFilePath - 待反编译的 class 文件的绝对路径
   * @returns {Promise<string>} 反编译出来的源码
   */
  const decompile = (classFilePath) =>
    arthasRemote.decompileClass(client, {
      javaPath: server.javaPath,
      version,
      remoteDir,
      classFilePath,
      timeoutMs: arthasRemote.COMMAND_TIMEOUT_MS,
    });
  /** @type {ClassDiffLike[]} */
  const diffs = [];
  for (const className of classNames) {
    try {
      const { hash } = await arthasRemote.fetchClassLoaderHash(client, target, className);
      const dumpedPath = await arthasRemote.dumpRunningClass(client, target, className, hash, dumpDir);
      const oldSource = await decompile(dumpedPath);
      const newSource = await decompile(`${remoteDir}/${remoteRelativePathOf(className, `${simpleNameOf(className)}.class`)}`);
      diffs.push({ className, ok: true, error: null, oldSource, newSource });
    } catch (err) {
      diffs.push({ className, ok: false, error: messageOf(err), oldSource: '', newSource: '' });
    }
  }
  return diffs;
};

/**
 * 对需要预览的节点取差异（同一台服务器只取第一个选中节点；每个类各取一次，失败不阻断）
 * @param {DiffParams} params - 参数
 * @returns {Promise<import('./remote-deploy.js').DiffSourceLike[]>} 各节点、各类的差异
 */
const previewDiff = async (params) => {
  /** @type {import('./remote-deploy.js').DiffSourceLike[]} */
  const diffs = [];
  const takenServers = new Set();
  for (const node of params.previewNodes) {
    // 约定 §5.6：同一台服务器只取第一个选中节点
    if (takenServers.has(node.serverId)) continue;
    takenServers.add(node.serverId);
    const server = params.servers.get(node.serverId);
    const remoteDir = params.remoteDirs[node.serverId];
    /** @type {ClassDiffLike[]} */
    let classDiffs;
    if (server === undefined) {
      classDiffs = failedClassDiffsOf(params.classNames, '找不到这台服务器的配置');
    } else if (remoteDir === undefined) {
      classDiffs = failedClassDiffsOf(params.classNames, '该服务器上传失败，无法取差异');
    } else {
      try {
        // 一个节点一条连接，逐类取；超时按类数放大，每个类各有一份预算
        classDiffs = await withTempConnection(
          server,
          (client) => classDiffsOn(client, { server, node, remoteDir }, params.classNames),
          DIFF_TIMEOUT_MS * Math.max(1, params.classNames.length),
        );
      } catch (err) {
        classDiffs = failedClassDiffsOf(params.classNames, messageOf(err));
      }
    }
    for (const item of classDiffs) {
      diffs.push({ ...item, serverId: node.serverId, serverName: node.serverName, pid: node.pid });
      const outcome = item.ok ? '两端反编译完成' : `失败：${item.error ?? ''}`;
      params.onLog(item.ok ? 'info' : 'error', `[${node.serverName}] PID ${node.pid} ${item.className} 取差异：${outcome}`);
    }
  }
  return diffs;
};

module.exports = { DIFF_TIMEOUT_MS, failedClassDiffsOf, classDiffsOn, previewDiff };
