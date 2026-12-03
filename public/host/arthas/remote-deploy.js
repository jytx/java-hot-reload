/**
 * @file 远端部署（CommonJS，preload 侧）：上传编译产物、给生产节点取差异
 *
 * 对应实施约定 §3.1 的第 4、5 步：
 * 4. 上传：各服务器并行。远端目录 <remoteWorkDir>/<前缀>-<yyyyMMddHHmmss>-<随机后缀>/，
 *    独占创建并校验属主；产物按包路径放在目录下的子目录里（不同包的同名类不会互相覆盖）；
 *    需要差异预览的服务器额外上传 HrDecompile.class。
 *    失败的服务器记入 failedServers，不阻断整批；全部失败才报错。
 *
 * 取差异（第 5 步）在同目录的 diff-preview.js。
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
const { remoteRelativePathOf } = require('./class-files.js');

/** 独立反编译入口类的 class 文件（本插件随包分发，直接复制自实测样本） */
const DECOMPILER_CLASS_PATH = path.join(__dirname, 'resources', 'HrDecompile.class');

/** 上传的超时上限（毫秒） */
const UPLOAD_TIMEOUT_MS = 120000;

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
 * @property {string} className 这个 class 属于哪个类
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
 * 差异源（结构见 src/types/run.ts 的 DiffSource）；取差异在同目录的 diff-preview.js
 * @typedef {object} DiffSourceLike
 * @property {string} className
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
 * @property {ClassFileLike[]} classFiles 编译产物（每个带所属的类）
 * @property {string} dirNamePrefix 远端目录名的前缀（类简名）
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
 * 远端工作目录：去掉尾部斜杠，空值按根目录处理。
 * @param {ServerLike} server - 服务器配置
 * @returns {string} 远端工作目录
 */
const remoteWorkDirOf = (server) => server.remoteWorkDir.replace(/\/+$/, '') || '/';

/**
 * 拼出远端目录：<remoteWorkDir>/<前缀>-<yyyyMMddHHmmss>-<随机后缀>
 * 目录名带随机后缀、独占创建、校验属主，三条一起才挡得住「同机低权用户抢先建目录再替换 class」
 * @param {ServerLike} server - 服务器配置
 * @param {string} dirNamePrefix - 目录名前缀（类简名）
 * @returns {string} 远端目录的绝对路径（末尾没有斜杠）
 */
const remoteDirOf = (server, dirNamePrefix) =>
  path.posix.join(remoteWorkDirOf(server), remoteDirNameOf(dirNamePrefix, new Date()));

/**
 * 上传清单：每个产物的本地路径与它在批次目录里的相对路径。
 * 相对路径重复说明两份产物会写到同一个远端文件、后写的把先写的盖掉，直接拒绝。
 * @param {ClassFileLike[]} classFiles - 编译产物
 * @returns {{localPath: string, fileName: string}[]} 上传清单
 * @throws {Error} 相对路径重复
 */
const uploadPayloadOf = (classFiles) => {
  const payload = classFiles.map((file) => ({
    localPath: file.path,
    fileName: remoteRelativePathOf(file.className, file.name),
  }));
  const seen = new Set();
  for (const item of payload) {
    if (seen.has(item.fileName)) throw new Error(`有两份编译产物会上传到同一个远端文件：${item.fileName}`);
    seen.add(item.fileName);
  }
  return payload;
};

/**
 * 把编译产物上传到各台服务器（并行；失败的记入 failedServers，不阻断整批）
 * @param {UploadParams} params - 参数
 * @returns {Promise<UploadOutcome>} 上传结果
 * @throws {Error} 两份产物的远端相对路径相同
 */
const uploadClassFiles = async (params) => {
  // 先校验清单：任何一台服务器开始上传之前就发现重复
  const payload = uploadPayloadOf(params.classFiles);
  const results = await Promise.all(
    params.servers.map(async (server) => {
      const remoteDir = remoteDirOf(server, params.dirNamePrefix);
      // 需要取差异的服务器额外上传 HrDecompile.class：差异预览要在远端单独起 JVM 反编译新 class
      const files = params.previewServerIds.has(server.id)
        ? [...payload, { localPath: DECOMPILER_CLASS_PATH, fileName: 'HrDecompile.class' }]
        : payload;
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
              files,
              effectiveUserOf(server.username, server.startText),
              UPLOAD_TIMEOUT_MS,
              null,
            );
          },
          UPLOAD_TIMEOUT_MS,
        );
        params.onLog('info', `[${server.name}] 上传 ${files.length} 个文件到 ${remoteDir}`);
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

module.exports = {
  DECOMPILER_CLASS_PATH,
  UPLOAD_TIMEOUT_MS,
  remoteWorkDirOf,
  remoteDirOf,
  uploadPayloadOf,
  uploadClassFiles,
};
