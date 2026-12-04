/**
 * @file 单节点替换（CommonJS，preload 侧）：逐类 sc -d 取 hash → 按 hash 分组 retransform 批量替换
 *
 * 从 pipeline.js 拆出来：编排（谁先谁后、失败即停）与「一个节点怎么替换」是两件事，
 * 放一起会让 pipeline.js 超过 300 行的上限。
 *
 * 连接复用：同一台服务器上连续的节点走同一条 SSH 连接（约定 §3.1），
 * 所以连接由 Session 持有，切换服务器时关掉上一条。
 */

const { emitLog } = require('../event-bridge.js');
const { connect, disconnect } = require('../ssh/connection.js');
const { effectiveUserOf } = require('../ssh/command-wrap.js');
const arthasRemote = require('./arthas-remote.js');
const attachGuard = require('./attach-guard.js');
const { remoteRelativePathOf } = require('./class-files.js');

/** 连接就绪的超时（毫秒） */
const CONNECT_TIMEOUT_MS = 60000;

/**
 * 目标节点（结构见 src/types/run.ts 的 TargetProcess）
 * @typedef {object} TargetProcessLike
 * @property {string} serverId
 * @property {string} serverName
 * @property {number} pid
 * @property {string} user
 * @property {string} command
 * @property {string} startedAt
 * @property {number} telnetPort
 */

/**
 * 节点结果（结构见 src/types/run.ts 的 NodeResult）
 * @typedef {object} NodeResultLike
 * @property {TargetProcessLike} process
 * @property {string} status
 * @property {string | null} classLoaderHash
 * @property {string} message
 */

/**
 * 连接持有者：同一台服务器连续的节点复用同一条连接
 * @typedef {object} Session
 * @property {{serverId: string, client: import('../ssh/exec.js').SshClient} | null} current
 */

/**
 * 服务器配置（结构见 src/types/config.ts 的 ServerConfig，与 remote-deploy.js 的 ServerLike 同形）
 * @typedef {import('./remote-deploy.js').ServerLike} ServerLike
 */

/**
 * 编译产物（结构见 src/types/run.ts 的 ClassFileInfo）
 * @typedef {import('./remote-deploy.js').ClassFileLike} ClassFileLike
 */

/**
 * 执行节点所需的上下文
 * @typedef {object} NodeRunContext
 * @property {string[]} classNames 本次要热更的类全名
 * @property {ClassFileLike[]} classFiles 本次上传的产物（每个带所属的类）
 * @property {Record<string, string>} remoteDirs serverId → 远端目录
 * @property {Map<string, ServerLike>} servers serverId → 服务器配置
 * @property {Map<string, string>} versions serverId → 本次用的 Arthas 版本
 * @property {Set<string>} [failedServerIds] 上传失败的服务器；链路的批次登记里有，单独调用 runNode 时可以没有
 */

/**
 * 新建一个连接持有者
 * @returns {Session} 连接持有者
 */
const createSession = () => ({ current: null });

/**
 * 关掉当前持有的连接
 * @param {Session} session - 连接持有者
 */
const closeSession = (session) => {
  if (session.current === null) return;
  disconnect(session.current.client);
  session.current = null;
};

/**
 * 拿到这台服务器可用的连接（同服务器直接复用，换服务器就重开）
 * @param {Session} session - 连接持有者
 * @param {ServerLike} server - 服务器配置
 * @returns {Promise<import('../ssh/exec.js').SshClient>} 已就绪的 client
 */
const ensureSession = async (session, server) => {
  if (session.current !== null && session.current.serverId === server.id) return session.current.client;
  closeSession(session);
  const client = await connect(server, CONNECT_TIMEOUT_MS);
  session.current = { serverId: server.id, client };
  return client;
};

/**
 * 节点结果
 * @param {TargetProcessLike} target - 目标节点
 * @param {string} status - 状态
 * @param {string} message - 失败原因或 Arthas 输出的最后一行
 * @param {string | null} [classLoaderHash] - 取到的 classLoaderHash
 * @returns {NodeResultLike} 节点结果
 */
const nodeResultOf = (target, status, message, classLoaderHash) => ({
  process: { ...target },
  status,
  classLoaderHash: classLoaderHash === undefined ? null : classLoaderHash,
  message,
});

/**
 * 取本次要用的 Arthas 版本（同一台服务器只取一次）
 * @param {NodeRunContext} context - 执行上下文
 * @param {ServerLike} server - 服务器配置
 * @param {import('../ssh/exec.js').SshClient} client - 已就绪的 client
 * @returns {Promise<string>} Arthas 版本
 */
const resolveVersion = async (context, server, client) => {
  const cached = context.versions.get(server.id);
  if (cached !== undefined) return cached;
  const version = await arthasRemote.resolveArthasVersion(client, server);
  context.versions.set(server.id, version);
  return version;
};

/**
 * 替换一个节点之前就能判断出的「不能执行」的原因（不需要连接服务器）
 * @param {NodeRunContext} context - 执行上下文
 * @param {TargetProcessLike} target - 目标节点
 * @returns {string | null} 不能执行的原因；可以执行时返回 null
 */
const precheckReasonOf = (context, target) => {
  const server = context.servers.get(target.serverId);
  if (server === undefined) return '找不到这台服务器的配置';
  if (context.remoteDirs[target.serverId] === undefined) return '该服务器没有上传目录';
  // 校验用「实际执行命令的用户」：切换了身份的话，attach 的权限按目标用户算，
  // 不是按 SSH 登录用户算（root 能 attach 任何人，appuser 只能 attach 自己的）
  return attachGuard.attachOwnerError(
    effectiveUserOf(server.username, server.startText),
    target.user,
  );
};

/**
 * 执行前逐个节点检查「能不能替换」：找不到服务器配置、没有上传目录、登录用户无权 attach 目标进程。
 *
 * 必须在节点循环之前对全部节点统一做：放在循环里的话，有问题的节点排在后面时，前面的节点已经替换完，
 * 目标 JVM 里一半是新 class、一半是旧的。这里只要有一个节点过不了，整批都不执行。
 * @param {string} buildId - 批次号
 * @param {NodeRunContext} context - 执行上下文
 * @param {TargetProcessLike[]} targets - 本次要执行的全部节点
 * @returns {NodeResultLike[]} 有问题的节点（状态 failed）；全部可以执行时为空数组
 */
const findBlockedNodes = (buildId, context, targets) => {
  /** @type {NodeResultLike[]} */
  const blocked = [];
  for (const target of targets) {
    // 上传失败的服务器上的节点本来就按「未执行」跳过（约定 §3.1），不算「有节点无法执行」，不能连累别的服务器
    if (context.failedServerIds !== undefined && context.failedServerIds.has(target.serverId)) continue;
    const reason = precheckReasonOf(context, target);
    if (reason === null) continue;
    emitLog(buildId, 'error', `[${target.serverName}] PID ${target.pid} ${reason}`);
    blocked.push(nodeResultOf(target, 'failed', reason));
  }
  return blocked;
};

/**
 * 按取到的 classLoaderHash 给要替换的类分组。
 * 不同的类可能由不同的 ClassLoader 加载（比如分别来自两个 jar），retransform 必须按 hash 分别下发；
 * 同一个 hash 下的类合并成一条命令，少启动几次 arthas-boot（每启动一次都要 attach 一回）。
 * @param {{className: string, hash: string}[]} hashed - 每个类取到的 hash（按取的顺序）
 * @returns {{hash: string, classNames: string[]}[]} 分组（按 hash 首次出现的顺序）
 */
const hashGroupsOf = (hashed) => {
  /** @type {{hash: string, classNames: string[]}[]} */
  const groups = [];
  for (const item of hashed) {
    const existing = groups.find((group) => group.hash === item.hash);
    if (existing !== undefined) existing.classNames.push(item.className);
    else groups.push({ hash: item.hash, classNames: [item.className] });
  }
  return groups;
};

/**
 * 一组类（某个 hash 下的全部类）的远端 class 路径
 * @param {{ classFiles: ClassFileLike[] }} context - 执行上下文（只用到的产物这一项）
 * @param {string} remoteDir - 这台服务器的上传目录
 * @param {string[]} classNames - 这一组里的类全名
 * @returns {string[]} 远端 class 文件的绝对路径
 */
const classPathsOf = (context, remoteDir, classNames) =>
  context.classFiles
    .filter((file) => classNames.includes(file.className))
    .map((file) => `${remoteDir}/${remoteRelativePathOf(file.className, file.name)}`);

/** 节点结果里记的 hash：这个节点上用到的全部 classLoaderHash（去重），只有一个时就是它本身；一个都没取到时为 null */
const hashTextOf = (/** @type {string[]} */ hashes) => {
  const unique = [...new Set(hashes)];
  if (unique.length === 0) return null;
  return unique.join('、');
};

/**
 * 替换一个节点：先逐类 sc -d 取 hash，全部取到之后按 hash 分组 retransform。
 * 分两步走是为了「有一个类没被加载，这个节点就一个都不替换」：边取边换的话，前面的类已经换进去了，
 * 才发现后面那个类做不了，目标 JVM 里一半新一半旧。
 * @param {string} buildId - 批次号
 * @param {NodeRunContext} context - 执行上下文
 * @param {TargetProcessLike} target - 目标节点
 * @param {Session} session - 连接持有者
 * @returns {Promise<NodeResultLike>} 节点结果
 */
const runNode = async (buildId, context, target, session) => {
  const label = `[${target.serverName}] PID ${target.pid} `;
  // 兜底再查一次：execute 入口已经对全部节点统一查过（findBlockedNodes），这里防的是绕过入口的直接调用
  const reason = precheckReasonOf(context, target);
  if (reason !== null) {
    emitLog(buildId, 'error', `${label} ${reason}`);
    return nodeResultOf(target, 'failed', reason);
  }
  const server = /** @type {ServerLike} */ (context.servers.get(target.serverId));
  const remoteDir = /** @type {string} */ (context.remoteDirs[target.serverId]);
  // 已经取到的 hash：后面某一步失败时也要留在节点结果里供台账使用
  /** @type {string[]} */
  let hashes = [];
  try {
    const client = await ensureSession(session, server);
    const version = await resolveVersion(context, server, client);
    const arthasTarget = {
      javaPath: server.javaPath,
      bootJarPath: server.bootJarPath,
      version,
      pid: target.pid,
      telnetPort: target.telnetPort,
      timeoutMs: arthasRemote.COMMAND_TIMEOUT_MS,
      // 命令输出逐行进日志：界面结果条上的「完整输出见下方日志」靠它
      onOutput: (/** @type {string} */ output) => {
        for (const line of output.split('\n')) {
          if (line.trim() === '') continue;
          emitLog(buildId, 'info', `${label} ${line}`);
        }
      },
    };
    // 每个类取到的 hash（按取的顺序）
    const hashed = /** @type {{className: string, hash: string}[]} */ ([]);
    for (const className of context.classNames) {
      const fetched = await arthasRemote.fetchClassLoaderHash(client, arthasTarget, className);
      emitLog(buildId, 'info', `${label} ${className} sc -d → classLoaderHash ${fetched.hash}`);
      if (fetched.hashes.length > 1) {
        emitLog(buildId, 'warn', `${label} ${className} 存在多个 classLoaderHash（${fetched.hashes.join('、')}），取第一个：${fetched.hash}`);
      }
      hashed.push({ className, hash: fetched.hash });
      hashes = hashed.map((item) => item.hash);
    }
    // 最后一条 retransform 输出的最后一行：NodeResult.message 按约定只保留它
    let lastLine = '';
    for (const group of hashGroupsOf(hashed)) {
      const classPaths = classPathsOf(context, remoteDir, group.classNames);
      const result = await arthasRemote.retransformClass(client, arthasTarget, group.hash, classPaths);
      // 成功输出里的 size 必须等于这一条命令替换的 class 文件数
      if (result.ok && result.size !== null && result.size !== classPaths.length) {
        const message = `retransform success, size: ${result.size}，但本次上传了 ${classPaths.length} 个 class`;
        emitLog(buildId, 'error', `${label} ${group.classNames.join('、')} ${message}`);
        return nodeResultOf(target, 'failed', message, hashTextOf(hashes));
      }
      emitLog(buildId, result.ok ? 'ok' : 'error', `${label} ${result.message}`);
      // 失败即停：这个节点上后面的类不再替换
      if (!result.ok) return nodeResultOf(target, 'failed', result.lastLine, hashTextOf(hashes));
      lastLine = result.lastLine;
    }
    return nodeResultOf(target, 'ok', lastLine, hashTextOf(hashes));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emitLog(buildId, 'error', `${label} ${message}`);
    return nodeResultOf(target, 'failed', message, hashTextOf(hashes));
  }
};

module.exports = {
  CONNECT_TIMEOUT_MS,
  createSession,
  closeSession,
  ensureSession,
  nodeResultOf,
  resolveVersion,
  precheckReasonOf,
  findBlockedNodes,
  hashGroupsOf,
  classPathsOf,
  hashTextOf,
  runNode,
};
