/**
 * @file 热更新链路编排（CommonJS，preload 侧）：prepare / execute / cancelRun
 *
 * 行为以实施约定 §3.1 为准：
 * 1. 批次号由渲染层生成并随 PrepareRequest.buildId 传进来，链路原样用它；
 * 2. 编译 → 收集产物 → 校验 class 主版本号 → 上传 → （有生产节点时）取差异；
 * 3. execute 按节点串行替换，某节点失败即停，其余节点置为 skipped；
 * 4. execute 结束后清除批次登记：同一个 buildId 不能再次 execute。
 *
 * 一个批次可以热更同一个模块的多个类：编译在 build/module-compile.js，上传在 arthas/remote-deploy.js，
 * 取差异在 arthas/diff-preview.js，单节点替换在 arthas/node-runner.js，这里只做编排与事件推送。
 */

const { emitLog, emitNode } = require('./event-bridge.js');
const classFiles = require('./arthas/class-files.js');
const attachGuard = require('./arthas/attach-guard.js');
const remoteDeploy = require('./arthas/remote-deploy.js');
const diffPreview = require('./arthas/diff-preview.js');
const nodeRunner = require('./arthas/node-runner.js');
const { effectiveUserOf } = require('./ssh/command-wrap.js');
const { CANCELLED_MESSAGE } = require('./build/local-build.js');
const { compileModule, setClasspathCacheDirProvider } = require('./build/module-compile.js');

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
 * 准备请求（结构见 src/types/run.ts 的 PrepareRequest）
 * @typedef {object} PrepareRequestLike
 * @property {string} buildId
 * @property {number | null} targetJavaMajorVersion
 * @property {import('./build/local-build.js').ProjectLike} project
 * @property {{moduleDir: string}} module
 * @property {string[]} javaFiles 要热更新的 .java（同一个模块）
 * @property {string[]} classNames 类全名，与 javaFiles 一一对应
 * @property {remoteDeploy.ServerLike[]} servers
 * @property {remoteDeploy.TargetLike[]} previewNodes
 */

/**
 * 准备结果（结构见 src/types/run.ts 的 PrepareResult）
 * @typedef {object} PrepareResultLike
 * @property {string} buildId
 * @property {remoteDeploy.ClassFileLike[]} classFiles
 * @property {number} majorVersion
 * @property {Record<string, string>} remoteDirs
 * @property {{serverId: string, error: string}[]} failedServers
 * @property {remoteDeploy.DiffSourceLike[]} diffs
 */

/**
 * 批次登记项
 * @typedef {object} RunRecord
 * @property {boolean} cancelled 是否已请求中止
 * @property {boolean} executing 是否正在执行，防止同一批次并发进入节点循环
 * @property {AbortController} controller 编译期间的中止信号
 * @property {string} dirNamePrefix 上传目录名的前缀（首个类的简名）
 * @property {string[]} classNames 本次要热更的类全名
 * @property {remoteDeploy.ClassFileLike[]} classFiles 本次上传的产物
 * @property {Record<string, string>} remoteDirs serverId → 远端目录
 * @property {Set<string>} failedServerIds 上传失败的服务器
 * @property {Map<string, remoteDeploy.ServerLike>} servers serverId → 服务器配置
 * @property {Map<string, string>} versions serverId → 本次用的 Arthas 版本
 */

/** 批次登记：buildId → 本次热更新的状态。execute 凭 buildId 取用，结束后清除 */
const runs = new Map();

/**
 * 收集编译产物并校验 class 主版本号（实现在 class-files.js，这里只负责打日志）
 * @param {string} buildId - 批次号
 * @param {PrepareRequestLike} req - 准备请求
 * @param {string | null} classesDir - 产物所在目录；null 表示用 mvn 的 target/classes
 * @returns {Promise<{files: remoteDeploy.ClassFileLike[], majorVersion: number}>} 产物信息
 */
const collectArtifacts = async (buildId, req, classesDir) => {
  const artifacts = await classFiles.collectArtifactsOf(
    req.project.rootPath,
    req.module.moduleDir,
    req.classNames,
    req.targetJavaMajorVersion,
    classesDir === null ? undefined : classesDir,
  );
  const classCount = new Set(artifacts.files.map((file) => file.className)).size;
  emitLog(buildId, 'info', `${classCount} 个类共 ${artifacts.files.length} 个 class，主版本号 ${artifacts.majorVersion}`);
  if (artifacts.staleNames.length > 0) {
    // 不算失败，但要说出来：用户若确实删过内部类，看到这条就知道为什么少传了文件
    emitLog(
      buildId,
      'warn',
      `忽略 ${artifacts.staleNames.length} 个上次编译残留的 class（比主 class 旧得多）：${artifacts.staleNames.join('、')}`,
    );
  }
  return { files: artifacts.files, majorVersion: artifacts.majorVersion };
};

/**
 * 生产差异预览会先 attach 目标 JVM，因此在上传之前先校验属主。
 * 非生产节点没有预览步骤，由 execute 的节点 runner 在连接前做同样的校验。
 * @param {PrepareRequestLike} req - 准备请求
 * @returns {void} 校验通过
 */
const assertPreviewOwners = (req) => {
  const servers = new Map(req.servers.map((server) => [server.id, server]));
  for (const node of req.previewNodes) {
    const server = servers.get(node.serverId);
    if (server === undefined) throw new Error(`找不到服务器配置：${node.serverId}`);
    // attach 权限按「实际执行命令的用户」算：切换了身份的话不是 root，
    // 只能 attach 目标用户自己启动的 JVM
    const reason = attachGuard.attachOwnerError(
      effectiveUserOf(server.username, server.startText),
      node.user,
    );
    if (reason !== null) throw new Error(`[${server.name}] PID ${node.pid} ${reason}`);
  }
};

/**
 * 编译 → 上传 →（有生产节点时）取差异
 * @param {PrepareRequestLike} req - 准备请求
 * @returns {Promise<PrepareResultLike>} 准备结果
 */
const prepare = async (req) => {
  const buildId = req.buildId;
  assertPreviewOwners(req);
  /** @type {RunRecord} */
  const record = {
    cancelled: false,
    executing: false,
    controller: new AbortController(),
    dirNamePrefix: classFiles.simpleNameOf(req.classNames[0] ?? ''),
    classNames: req.classNames,
    classFiles: [],
    remoteDirs: {},
    failedServerIds: new Set(),
    servers: new Map(req.servers.map((server) => [server.id, server])),
    versions: new Map(),
  };
  runs.set(buildId, record);
  try {
    const classesDir = await compileModule(buildId, req, record);
    if (record.cancelled) throw new Error(CANCELLED_MESSAGE);
    const artifacts = await collectArtifacts(buildId, req, classesDir);
    const upload = await remoteDeploy.uploadClassFiles({
      servers: req.servers,
      classFiles: artifacts.files,
      dirNamePrefix: record.dirNamePrefix,
      previewServerIds: new Set(req.previewNodes.map((node) => node.serverId)),
      onLog: (level, text) => emitLog(buildId, level, text),
    });
    record.classFiles = artifacts.files;
    record.remoteDirs = upload.remoteDirs;
    record.failedServerIds = new Set(upload.failedServers.map((item) => item.serverId));
    if (upload.failedServers.length > 0 && upload.failedServers.length === req.servers.length) {
      throw new Error(`上传失败：${upload.failedServers.map((item) => item.error).join('；')}`);
    }
    // 上传与取差异都没法中途打断。期间点了中止就在这里停下：以「已取消」收场，与编译期间中止同一条路，
    // 不进入确认框、也不进入节点替换（渲染层按「已中止」呈现，不当成失败）。
    if (record.cancelled) throw new Error(CANCELLED_MESSAGE);
    const diffs = await diffPreview.previewDiff({
      previewNodes: req.previewNodes,
      servers: record.servers,
      remoteDirs: upload.remoteDirs,
      classNames: req.classNames,
      onLog: (level, text) => emitLog(buildId, level, text),
    });
    if (record.cancelled) throw new Error(CANCELLED_MESSAGE);
    return {
      buildId,
      classFiles: artifacts.files,
      majorVersion: artifacts.majorVersion,
      remoteDirs: upload.remoteDirs,
      failedServers: upload.failedServers,
      diffs,
    };
  } catch (err) {
    // 没准备成功的批次不留登记：之后若有人拿它调 execute，会得到「未知的批次号」
    runs.delete(buildId);
    throw err;
  }
};

/**
 * 按节点串行 retransform，失败即停
 * @param {string} buildId - prepare 返回的批次号
 * @param {TargetProcessLike[]} targets - 要执行的节点
 * @returns {Promise<{nodes: NodeResultLike[], cancelled: boolean}>} 执行结果
 */
const execute = async (buildId, targets) => {
  const record = runs.get(buildId);
  if (record === undefined) throw new Error(`未知的批次号：${buildId}`);
  if (record.executing) throw new Error(`批次 ${buildId} 正在执行，不能重复开始`);
  record.executing = true;
  /** @type {NodeResultLike[]} */
  const nodes = [];
  const session = nodeRunner.createSession();
  try {
    // 执行前对全部节点统一检查一遍：有一个节点就替换不了的话，一个都不替换，避免替换到一半才停
    const blocked = nodeRunner.findBlockedNodes(buildId, record, targets);
    if (blocked.length > 0) {
      const byTarget = new Map(blocked.map((item) => [`${item.process.serverId}/${item.process.pid}`, item]));
      for (const target of targets) {
        const hit = byTarget.get(`${target.serverId}/${target.pid}`);
        const outcome =
          hit ?? nodeRunner.nodeResultOf(target, 'skipped', '有节点无法执行，整批未替换');
        nodes.push(outcome);
        emitNode(buildId, outcome);
      }
      return { nodes, cancelled: record.cancelled };
    }
    let stopped = false;
    for (const target of targets) {
      // 上传失败的服务器不执行（约定 §3.1）
      if (record.failedServerIds.has(target.serverId)) {
        const skipped = nodeRunner.nodeResultOf(target, 'skipped', '该服务器上传失败，已跳过');
        nodes.push(skipped);
        emitNode(buildId, skipped);
        continue;
      }
      // 失败即停 / 已中止：剩下的节点都不再执行
      if (stopped || record.cancelled) {
        const skipped = nodeRunner.nodeResultOf(target, 'skipped', '');
        nodes.push(skipped);
        emitNode(buildId, skipped);
        continue;
      }
      emitNode(buildId, nodeRunner.nodeResultOf(target, 'running', ''));
      const outcome = await nodeRunner.runNode(buildId, record, target, session);
      nodes.push(outcome);
      emitNode(buildId, outcome);
      if (outcome.status === 'failed') stopped = true;
    }
    return { nodes, cancelled: record.cancelled };
  } finally {
    record.executing = false;
    nodeRunner.closeSession(session);
    // 约定 §3.1：execute 结束后清除批次登记，同一批次号不能再次 execute
    runs.delete(buildId);
  }
};

/**
 * 放弃一个批次：只 prepare 过、不打算执行热更新的批次用它清掉登记。
 * execute 结束后本来就会清登记；「代码差异」这种只取差异不执行的场景要显式清，
 * 否则批次登记会一直留在宿主内存里。
 * @param {string} buildId - 批次号
 */
const discardRun = (buildId) => {
  runs.delete(buildId);
};

/**
 * 中止本次执行：编译中则结束编译进程；节点循环中则当前节点做完即停
 * @param {string} buildId - 批次号
 */
const cancelRun = (buildId) => {
  const record = runs.get(buildId);
  if (record === undefined) return;
  record.cancelled = true;
  record.controller.abort();
};

module.exports = { prepare, execute, cancelRun, discardRun, setClasspathCacheDirProvider };
