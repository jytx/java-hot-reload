/**
 * @file 远端部署（CommonJS，preload 侧）：上传编译产物、给生产节点取差异
 *
 * 对应实施约定 §3.1 的第 4、5 步：
 * 4. 上传：各服务器并行。远端目录 <remoteWorkDir>/<类简名>-<yyyyMMddHHmmss>-<随机后缀>/，
 *    独占创建并校验属主；需要差异预览的服务器额外上传 HrDecompile.class。
 *    失败的服务器记入 failedServers，不阻断整批；全部失败才报错。
 * 5. 差异预览：对 previewNodes 逐个取差异，失败不阻断，记入该差异项的 error。
 *
 * 差异的两端都必须是反编译源码（约定 §5.6）：
 * - 「服务器当前版本」用 jad 取内存里正在运行的字节码反编译（包含此前热更过的结果）；
 * - 「本地新版本」用 HrDecompile 在远端单独起一个 JVM 反编译上传的新 class。
 * 两边走同一个反编译器，格式差异相互抵消，逐行 diff 只剩真实改动。
 */

const path = require('path');
const {
  withTempConnection,
  uploadFiles,
  assertTrustedDir,
  remoteDirNameOf,
  execWithClient,
  shellQuote,
  effectiveUserOf,
} = require('../ssh/exec-channel.js');
const arthasRemote = require('./arthas-remote.js');

/** 独立反编译入口类的 class 文件（本插件随包分发，直接复制自实测样本） */
const DECOMPILER_CLASS_PATH = path.join(__dirname, 'resources', 'HrDecompile.class');

/** 上传的超时上限（毫秒） */
const UPLOAD_TIMEOUT_MS = 120000;

/** 单条 Arthas 命令的超时上限（毫秒） */
const NODE_TIMEOUT_MS = 120000;

/** 取一次差异（sc + jad + 独立反编译三条命令）的总超时上限（毫秒） */
const DIFF_TIMEOUT_MS = 300000;

/**
 * 服务器配置（结构见 src/types/config.ts 的 ServerConfig）
 * @typedef {object} ServerLike
 * @property {string} id
 * @property {string} name
 * @property {string} host
 * @property {number} port
 * @property {string} username
 * @property {string} [startText] 开始时发送的文本：切换到另一个用户执行远端命令（如 su - appuser）
 * @property {'password' | 'privateKey'} authType
 * @property {string} password
 * @property {string} privateKeyPath
 * @property {string} passphrase
 * @property {string} env
 * @property {string} javaPath
 * @property {string} bootJarPath
 * @property {string} arthasVersion
 * @property {string} remoteWorkDir
 */

/**
 * 日志级别（与 event-bridge 的 hr:log 一致）
 * @typedef {'info' | 'ok' | 'warn' | 'error'} LogLevel
 */

/**
 * 编译产物（结构见 src/types/run.ts 的 ClassFileInfo）
 * @typedef {object} ClassFileLike
 * @property {string} name
 * @property {string} path
 * @property {number} size
 */

/**
 * 目标节点（结构见 src/types/run.ts 的 TargetProcess）
 * @typedef {object} TargetLike
 * @property {string} serverId
 * @property {string} serverName
 * @property {number} pid
 * @property {string} user
 * @property {number} telnetPort
 */

/**
 * 差异源（结构见 src/types/run.ts 的 DiffSource）
 * @typedef {object} DiffSourceLike
 * @property {string} serverId
 * @property {string} serverName
 * @property {number} pid
 * @property {boolean} ok
 * @property {string | null} error
 * @property {string} oldSource
 * @property {string} newSource
 */

/**
 * 上传产物
 * @typedef {object} UploadParams
 * @property {ServerLike[]} servers 目标服务器
 * @property {ClassFileLike[]} classFiles 编译产物
 * @property {string} simpleName 类简名（远端目录名前缀）
 * @property {Set<string>} previewServerIds 需要取差异的服务器 id（要额外上传 HrDecompile.class）
 * @property {(level: LogLevel, text: string) => void} onLog 日志回调
 */

/**
 * 上传的结果
 * @typedef {object} UploadOutcome
 * @property {Record<string, string>} remoteDirs serverId → 远端目录
 * @property {{serverId: string, error: string}[]} failedServers 上传失败的服务器
 */

/**
 * 取差异
 * @typedef {object} DiffParams
 * @property {TargetLike[]} previewNodes 需要取差异的节点
 * @property {Map<string, ServerLike>} servers serverId → 服务器配置
 * @property {Record<string, string>} remoteDirs serverId → 远端目录
 * @property {string} className 类全名
 * @property {string} mainClassName 主 class 的文件名（X.class）
 * @property {(level: LogLevel, text: string) => void} onLog 日志回调
 */

/**
 * 远端工作目录：去掉尾部斜杠，空值按根目录处理。
 * @param {ServerLike} server - 服务器配置
 * @returns {string} 远端工作目录
 */
const remoteWorkDirOf = (server) => server.remoteWorkDir.replace(/\/+$/, '') || '/';

/**
 * 拼出远端目录：<remoteWorkDir>/<类简名>-<yyyyMMddHHmmss>-<随机后缀>
 * 目录名带随机后缀、独占创建、校验属主，三条一起才挡得住「同机低权用户抢先建目录再替换 class」
 * @param {ServerLike} server - 服务器配置
 * @param {string} simpleName - 类简名
 * @returns {string} 远端目录的绝对路径（末尾没有斜杠）
 */
const remoteDirOf = (server, simpleName) =>
  path.posix.join(remoteWorkDirOf(server), remoteDirNameOf(simpleName, new Date()));

/**
 * 把编译产物上传到各台服务器（并行；失败的记入 failedServers，不阻断整批）
 * @param {UploadParams} params - 参数
 * @returns {Promise<UploadOutcome>} 上传结果
 */
const uploadClassFiles = async (params) => {
  const results = await Promise.all(
    params.servers.map(async (server) => {
      const remoteDir = remoteDirOf(server, params.simpleName);
      const payload = params.classFiles.map((file) => ({ localPath: file.path, fileName: file.name }));
      // 需要取差异的服务器额外上传 HrDecompile.class：差异预览要在远端单独起 JVM 反编译新 class
      if (params.previewServerIds.has(server.id)) {
        payload.push({ localPath: DECOMPILER_CLASS_PATH, fileName: 'HrDecompile.class' });
      }
      try {
        await withTempConnection(
          server,
          async (client) => {
            const workDir = remoteWorkDirOf(server);
            // -m 700：新建出来的目录只属主可写。不带 -m 时权限由远端 umask 决定
            // （umask 002 的机器上是 775，group 可写），紧接着的 dir-trust 校验
            // 会以「其他用户可以改动其中的目录」把自己刚建的目录拒掉。
            // 目录已存在时 mkdir -p 不改它的权限，用户自己准备好的目录不受影响。
            const parent = await execWithClient(
              client,
              `mkdir -p -m 700 ${shellQuote(workDir)}`,
              UPLOAD_TIMEOUT_MS,
            );
            if (parent.code !== 0) {
              throw new Error(`远端工作目录 ${workDir} 创建失败（退出码 ${parent.code}）`);
            }
            // 工作目录可以递归创建，但必须是登录用户或 root 的、别人不能改动的真实目录：
            // 被低权用户抢先建好的话，批次目录建好后能被他改名换掉（规则见 dir-trust.js）。
            // 切换了执行身份的话，目录由目标用户建，属主按目标用户算。
            await assertTrustedDir(client, workDir, effectiveUserOf(server.username, server.startText), UPLOAD_TIMEOUT_MS);
            // 最终批次目录仍由 uploadFiles 独占创建并校验属主。
            return uploadFiles(
              client,
              remoteDir,
              payload,
              effectiveUserOf(server.username, server.startText),
              UPLOAD_TIMEOUT_MS,
              null,
            );
          },
          UPLOAD_TIMEOUT_MS,
        );
        params.onLog('info', `[${server.name}] 上传 ${payload.length} 个文件到 ${remoteDir}`);
        return { ok: true, serverId: server.id, remoteDir, error: '' };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        params.onLog('error', `[${server.name}] 上传失败：${message}`);
        return { ok: false, serverId: server.id, remoteDir: '', error: message };
      }
    }),
  );
  /** @type {Record<string, string>} */
  const remoteDirs = {};
  /** @type {{serverId: string, error: string}[]} */
  const failedServers = [];
  for (const item of results) {
    if (item.ok) remoteDirs[item.serverId] = item.remoteDir;
    else failedServers.push({ serverId: item.serverId, error: item.error });
  }
  return { remoteDirs, failedServers };
};

/**
 * 对需要预览的节点取差异（同一台服务器只取第一个选中节点；失败不阻断）
 * @param {DiffParams} params - 参数
 * @returns {Promise<DiffSourceLike[]>} 各节点的差异
 */
const previewDiff = async (params) => {
  /** @type {DiffSourceLike[]} */
  const diffs = [];
  const takenServers = new Set();
  for (const node of params.previewNodes) {
    // 约定 §5.6：同一台服务器只取第一个选中节点
    if (takenServers.has(node.serverId)) continue;
    takenServers.add(node.serverId);
    const server = params.servers.get(node.serverId);
    const remoteDir = params.remoteDirs[node.serverId];
    try {
      if (server === undefined) throw new Error('找不到这台服务器的配置');
      if (remoteDir === undefined) throw new Error('该服务器上传失败，无法取差异');
      const source = await withTempConnection(
        server,
        async (client) => {
          const version = await arthasRemote.resolveArthasVersion(client, server);
          const target = {
            javaPath: server.javaPath,
            bootJarPath: server.bootJarPath,
            version,
            pid: node.pid,
            telnetPort: node.telnetPort,
            timeoutMs: NODE_TIMEOUT_MS,
            // 取差异时的命令输出不进日志：jad 的输出是整份源码，进日志会把日志刷满
            onOutput: () => {},
          };
          const { hash } = await arthasRemote.fetchClassLoaderHash(client, target, params.className);
          const oldSource = await arthasRemote.jadSource(client, target, params.className, hash);
          const newSource = await arthasRemote.decompileClass(client, {
            javaPath: server.javaPath,
            version,
            remoteDir,
            classFilePath: `${remoteDir}/${params.mainClassName}`,
            timeoutMs: NODE_TIMEOUT_MS,
          });
          return { oldSource, newSource };
        },
        DIFF_TIMEOUT_MS,
      );
      diffs.push({
        serverId: node.serverId,
        serverName: node.serverName,
        pid: node.pid,
        ok: true,
        error: null,
        oldSource: source.oldSource,
        newSource: source.newSource,
      });
      params.onLog('info', `[${node.serverName}] PID ${node.pid} 取差异：jad 与 HrDecompile 完成`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      diffs.push({
        serverId: node.serverId,
        serverName: node.serverName,
        pid: node.pid,
        ok: false,
        error: message,
        oldSource: '',
        newSource: '',
      });
      params.onLog('error', `[${node.serverName}] PID ${node.pid} 取差异失败：${message}`);
    }
  }
  return diffs;
};

module.exports = {
  DECOMPILER_CLASS_PATH,
  UPLOAD_TIMEOUT_MS,
  NODE_TIMEOUT_MS,
  DIFF_TIMEOUT_MS,
  remoteWorkDirOf,
  remoteDirOf,
  uploadClassFiles,
  previewDiff,
};
