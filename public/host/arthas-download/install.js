/**
 * @file 推送安装（CommonJS，preload 侧，下载组）
 *
 * 逐台服务器安装（实施约定 §5.7）：
 * 1. 上传 zip（经 SSH exec 通道，不依赖 sftp 子系统；上传能力在 host/ssh/exec-channel.js 的 upload）；
 * 2. mkdir -p ~/.arthas/lib/<版本>/arthas；
 * 3. 解压（有 unzip 用 unzip -q -o，没有就退回 jar xf）；
 * 4. 确认 arthas-core.jar、arthas-agent.jar、arthas-spy.jar 三个文件都在；
 * 5. bootJarPath 不存在时才从解压目录复制一份过去，已存在不覆盖。
 * 已装同版本的服务器直接跳过。
 *
 * 「执行远程命令」是可注入的依赖：真实实现接 host/ssh/exec-channel.js，单测用假实现替换。
 * 远端命令的构造在同目录的 install-commands.js（纯函数，便于直接断言命令文本）。
 */

const path = require('path');
const {
  remoteDirNameOf,
  execWithClient,
  upload,
  withTempConnection,
  effectiveUserOf,
} = require('../ssh/exec-channel.js');
const { dirTrustErrorOf } = require('../ssh/dir-trust.js');
const { packageFileName } = require('./download.js');
const {
  REQUIRED_JARS,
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
} = require('./install-commands.js');

/**
 * 连接配置（ssh-config.js 里的 ServerConfigLike）
 * @typedef {import('../ssh/ssh-config.js').ServerConfigLike} ServerConfig
 */

/**
 * 推送安装用到的服务器信息：连接字段 + 安装相关字段
 * @typedef {ServerConfig & { id: string, name: string, remoteWorkDir: string, bootJarPath: string, updateBootJar?: boolean }} InstallTarget
 */

/**
 * 一台服务器上的安装过程结果
 * @typedef {object} InstallOutcome
 * @property {boolean} skipped - 是否因为已装同版本而跳过
 */

/**
 * 远端执行能力（可注入：单测用假实现替换真实的 SSH 通道）
 * @typedef {object} RemoteOps
 * @property {(server: InstallTarget, action: (client: object) => Promise<InstallOutcome>, timeoutMs: number) => Promise<InstallOutcome>} run - 连上服务器执行一段操作；timeoutMs 是「连接 + 整段操作」的总超时
 * @property {(client: object, command: string, timeoutMs: number) => Promise<{stdout: string, stderr: string, code: number}>} exec - 执行一条远端命令
 * @property {(client: object, localPath: string, remotePath: string, owner: string, timeoutMs: number, onProgress: ((sent: number, total: number) => void) | null) => Promise<{bytes: number}>} upload - 上传本地文件；onProgress 每写完一块调用一次
 */

/**
 * 单台服务器的推送结果（与契约的 PushResult 同形）
 * @typedef {object} PushResult
 * @property {string} serverId - 服务器 id
 * @property {boolean} ok - 是否成功
 * @property {boolean} skipped - 是否因为已装同版本而跳过
 * @property {string | null} error - 失败原因
 */

/**
 * 推送过程中的进度
 * @typedef {object} PushProgress
 * @property {number} received - 已传字节数
 * @property {number} total - 总字节数
 * @property {boolean} done - 是否已完成
 * @property {string | null} error - 失败原因
 */

/**
 * 推送安装的请求
 * @typedef {object} InstallRequest
 * @property {InstallTarget} server - 目标服务器
 * @property {string} version - 版本号
 * @property {string} packagePath - 本地完整包的路径
 * @property {number} size - 完整包的字节数
 * @property {RemoteOps} remote - 远端能力（可注入）
 * @property {number} timeoutMs - 远端命令与整段安装的超时上限（毫秒）：上传近 20MB 的包再解压，慢网时要给足
 * @property {(progress: PushProgress) => void} onProgress - 进度回调
 */

/**
 * 取错误信息
 * @param {unknown} err - 捕获到的错误
 * @returns {string} 错误文本
 */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * 执行远端命令并检查退出码：ssh2 的 exec 回调只代表通道建立成功，
 * 解压、复制等命令失败会体现在 close 事件的 code 里，必须显式拦截。
 * @param {RemoteOps} remote - 远端能力
 * @param {object} client - 已连接的客户端
 * @param {string} command - 远端命令
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<{stdout: string, stderr: string, code: number}>} 命令输出
 */
const execChecked = async (remote, client, command, timeoutMs) => {
  const result = await remote.exec(client, command, timeoutMs);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || '无输出';
    throw new Error(`远端命令失败（退出码 ${result.code}）：${detail}`);
  }
  return result;
};

/**
 * 检查安装目录里的三个必需 jar，返回缺失列表
 * @param {RemoteOps} remote - 远端能力
 * @param {object} client - 已连接的客户端
 * @param {string} version - Arthas 版本
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<string[]>} 缺失的 jar 文件名
 */
const missingRequiredJars = async (remote, client, version, timeoutMs) => {
  const checked = await execChecked(remote, client, buildJarCheckCommand(version), timeoutMs);
  const present = new Set(
    checked.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  );
  return REQUIRED_JARS.filter((name) => !present.has(name));
};

/**
 * 远端上传目录：<上传根目录>/arthas-<时间戳>-<随机后缀>
 * 名字带随机后缀，配合 upload 的独占创建与属主校验，防止同机低权用户抢先建好同名目录
 * @param {InstallTarget} server - 目标服务器
 * @returns {string} 远端目录
 */
const remoteUploadDir = (server) => path.posix.join(server.remoteWorkDir, remoteDirNameOf('arthas', new Date()));

/**
 * 服务器上有没有 unzip
 * @param {RemoteOps} remote - 远端能力
 * @param {object} client - 已连接的客户端
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<boolean>} 有 unzip 返回 true
 */
const detectUnzip = async (remote, client, timeoutMs) => {
  const result = await execChecked(remote, client, buildUnzipDetectCommand(), timeoutMs);
  return result.stdout.trim() === 'yes';
};

/**
 * 用新包里的 boot jar 换掉旧的（换之前先备份）
 *
 * 只在开了「一并更新 boot jar」时调用。
 * @param {RemoteOps} remote - 远端能力
 * @param {object} client - 已连接的客户端
 * @param {string} version - Arthas 版本
 * @param {string} bootJarPath - boot jar 的远端绝对路径
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<void>} 换完落定
 */
const replaceBootJar = async (remote, client, version, bootJarPath, timeoutMs) => {
  await execChecked(remote, client, buildReplaceBootJarCommand(version, bootJarPath), timeoutMs);
  const replaced = await execChecked(remote, client, buildBootJarCheckCommand(bootJarPath), timeoutMs);
  if (replaced.stdout.trim() !== 'yes') {
    throw new Error(`boot jar 更新后仍不存在：${bootJarPath}`);
  }
};

/**
 * 把完整包推送并安装到一台服务器
 * @param {InstallRequest} request - 安装请求
 * @returns {Promise<PushResult>} 推送结果
 */
const installToServer = async (request) => {
  const { server, version, remote, timeoutMs, onProgress } = request;
  /** @type {PushResult} */
  const result = { serverId: server.id, ok: false, skipped: false, error: null };
  try {
    // 总超时与单条命令用同一个上限：整段安装里的每一步都在它之内，整段自然也在
    const outcome = await remote.run(
      server,
      async (client) => {
        // 版本目录存在还不够：必须确认三个 jar 齐全，否则首次安装失败留下的残目录会被误判为已安装。
        const listed = await execChecked(remote, client, buildListInstalledCommand(), timeoutMs);
        if (parseInstalledVersions(listed.stdout).includes(version)) {
          const missing = await missingRequiredJars(remote, client, version, timeoutMs);
          if (missing.length === 0) {
            // 库不用重装，但开了「一并更新 boot jar」时仍要把 boot jar 换掉：
            // 用户想换 boot jar 时库往往早就装好了，这时直接跳过就永远换不了
            const bootJarPath = typeof server.bootJarPath === 'string' ? server.bootJarPath : '';
            if (server.updateBootJar === true && bootJarPath.trim() !== '') {
              await replaceBootJar(remote, client, version, bootJarPath, timeoutMs);
            }
            return { skipped: true };
          }
        }
        if (typeof server.remoteWorkDir !== 'string' || server.remoteWorkDir.trim() === '') {
          throw new Error('服务器未配置上传目录（remoteWorkDir）');
        }
        // 上传 zip 到一个随机名字的目录：upload 独占创建目录并校验属主
        const uploadDir = remoteUploadDir(server);
        const remoteZip = path.posix.join(uploadDir, packageFileName(version));
        /**
         * 上传目录是不是我们自己建出来的。
         * 只有 upload 成功过才说明目录是这次独占创建的；在那之前失败（多半是目录已存在）时它不是我们的，不能清理。
         */
        let uploaded = false;
        try {
          await execChecked(remote, client, buildMkdirUploadParentCommand(server.remoteWorkDir), timeoutMs);
          // 上传根目录必须可信：被别的用户抢先建好的话，zip 解压出来的 jar 会被人替换（规则见 dir-trust.js）
          // 属主按「实际执行命令的用户」算：切换了身份的话目录由目标用户建
          const owner = effectiveUserOf(server.username, server.startText);
          const stat = await execChecked(remote, client, buildStatDirCommand(server.remoteWorkDir), timeoutMs);
          const trustError = dirTrustErrorOf(stat.stdout, owner);
          if (trustError !== null) throw new Error(`远端目录 ${server.remoteWorkDir} ${trustError}`);
          onProgress({ received: 0, total: request.size, done: false, error: null });
          await remote.upload(client, request.packagePath, remoteZip, owner, timeoutMs, (sent, total) => {
            onProgress({ received: sent, total, done: false, error: null });
          });
          uploaded = true;
          // 解压到 ~/.arthas/lib/<版本>/arthas
          const hasUnzip = await detectUnzip(remote, client, timeoutMs);
          await execChecked(remote, client, buildMkdirInstallCommand(version), timeoutMs);
          await execChecked(remote, client, buildExtractCommand(version, remoteZip, hasUnzip), timeoutMs);
          await execChecked(remote, client, buildFlattenCommand(version), timeoutMs);
          // 校验三个 jar 都在
          const missing = await missingRequiredJars(remote, client, version, timeoutMs);
          if (missing.length > 0) {
            throw new Error(`解压后缺少 ${missing.join('、')}`);
          }
          // boot jar：默认已存在就不覆盖（那是多个节点共用的文件）；没配 bootJarPath 的老配置跳过这一步（库已经装好了）
          const bootJarPath = typeof server.bootJarPath === 'string' ? server.bootJarPath : '';
          if (bootJarPath.trim() !== '') {
            if (server.updateBootJar === true) {
              // 开关打开：用新包里的 boot jar 换掉旧的（命令内部先备份、内容相同则不动）
              await replaceBootJar(remote, client, version, bootJarPath, timeoutMs);
            } else {
              const bootExists = await execChecked(remote, client, buildBootJarCheckCommand(bootJarPath), timeoutMs);
              if (bootExists.stdout.trim() !== 'yes') {
                await execChecked(remote, client, buildCopyBootJarCommand(version, bootJarPath), timeoutMs);
                const copied = await execChecked(remote, client, buildBootJarCheckCommand(bootJarPath), timeoutMs);
                if (copied.stdout.trim() !== 'yes') {
                  throw new Error(`boot jar 复制后仍不存在：${bootJarPath}`);
                }
              }
            }
          }
          // 清理上传目录；清理失败也要暴露，避免远端日积月累撑爆磁盘
          await execChecked(remote, client, buildCleanupCommand(uploadDir), timeoutMs);
          return { skipped: false };
        } catch (err) {
          // 失败后尽力清理已上传的完整包；清理失败不覆盖原始安装错误。
          // 上传没成功过就不清理：那个目录不是这次建的（多半是别的会话正在用），删掉它可能删掉别人的东西
          if (!uploaded) throw err;
          try {
            await remote.exec(client, buildCleanupCommand(uploadDir), timeoutMs);
          } catch {
            /* 原始错误更重要，且连接可能已经断开 */
          }
          throw err;
        }
      },
      timeoutMs,
    );
    result.ok = true;
    result.skipped = outcome.skipped;
    onProgress({ received: request.size, total: request.size, done: true, error: null });
  } catch (err) {
    result.ok = false;
    result.skipped = false;
    result.error = messageOf(err);
    onProgress({ received: 0, total: request.size, done: false, error: result.error });
  }
  return result;
};

/**
 * 默认的远端能力：接真实的 SSH 通道
 * @returns {RemoteOps} 远端能力
 */
const createDefaultRemoteOps = () => ({
  run: (server, action, timeoutMs) => withTempConnection(server, action, timeoutMs),
  exec: (client, command, timeoutMs) =>
    execWithClient(/** @type {Parameters<typeof execWithClient>[0]} */ (client), command, timeoutMs),
  upload: (client, localPath, remotePath, owner, timeoutMs, onProgress) =>
    upload(
      /** @type {Parameters<typeof upload>[0]} */ (client),
      localPath,
      remotePath,
      owner,
      timeoutMs,
      onProgress,
    ),
});

module.exports = {
  REQUIRED_JARS,
  remoteUploadDir,
  installToServer,
  createDefaultRemoteOps,
};
