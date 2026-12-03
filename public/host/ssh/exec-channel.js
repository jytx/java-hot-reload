/**
 * @file SSH 通道门面（CommonJS，preload 侧共享模块）
 *
 * 把「连接」「执行命令」「上传文件」三件事聚到一个入口，
 * 让调用方（preload.js、链路层、下载组）只认这一个模块路径。
 * 各个能力仍按职责拆在同目录的其它文件里：
 * - shell-quote.js  单引号转义
 * - exec.js         在已就绪的连接上执行远程命令（输入立即 EOF、超时）
 * - connection.js   临时连接、测试连接
 * - upload.js       经 exec 通道上传文件（文件写入与大小核对）
 * - remote-dir.js   远端目录的独占创建、属主校验与可信性检查
 *
 * 来源：复制自 ssh-reverse-proxy/public/host/exec-channel.js（两个插件各自是独立仓库，无法共享代码），
 * 并按实施约定 §5.1 / §5.4 扩展了标准输入 EOF、超时与上传能力。
 */

const shellQuoteModule = require('./shell-quote.js');
const execModule = require('./exec.js');
const connectionModule = require('./connection.js');
const uploadModule = require('./upload.js');
const remoteDirModule = require('./remote-dir.js');
const commandWrapModule = require('./command-wrap.js');

/** 单引号转义：远端命令统一用 bash -c '<脚本>' hr <参数…>，脚本与每个参数各自转义 */
const shellQuote = shellQuoteModule.shellQuote;

/** 远端命令的默认超时（毫秒） */
const DEFAULT_EXEC_TIMEOUT_MS = execModule.DEFAULT_EXEC_TIMEOUT_MS;

/** 连接就绪的超时（毫秒） */
const DEFAULT_CONNECT_TIMEOUT_MS = connectionModule.DEFAULT_CONNECT_TIMEOUT_MS;

/** 在已就绪的 ssh2 client 上执行远程命令 */
const execWithClient = execModule.execWithClient;

/** 建立临时连接执行操作后立即断开 */
const withTempConnection = connectionModule.withTempConnection;

/** 建立连接并等待就绪，返回可复用的 client */
const connect = connectionModule.connect;

/** 断开连接 */
const disconnect = connectionModule.disconnect;

/** 测试连接：仅验证凭据与可达性 */
const testConnection = connectionModule.testConnection;

/** 这台服务器上实际执行命令的用户：切换了身份就是目标用户，否则是 SSH 登录用户 */
const effectiveUserOf = commandWrapModule.effectiveUserOf;

/** 从「开始时发送文本」里解析出切换到的目标用户 */
const switchUserOf = commandWrapModule.switchUserOf;

/** 生成带随机后缀的远端目录名 */
const remoteDirNameOf = remoteDirModule.remoteDirNameOf;

/** 把本地文件经 exec 通道写到远端（不依赖 sftp 子系统） */
const upload = uploadModule.upload;

/** 把一批本地文件写到同一个远端目录（目录只建一次） */
const uploadFiles = uploadModule.uploadFiles;

/** 独占创建远端目录并校验属主 */
const createRemoteDir = remoteDirModule.createRemoteDir;

/** 确认远端目录可以放心往里写（真实目录、属主是登录用户或 root、其他用户不能改动） */
const assertTrustedDir = remoteDirModule.assertTrustedDir;

/** 把一段字节写到远端文件并核对大小 */
const writeRemoteFile = uploadModule.writeRemoteFile;

module.exports = {
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_CONNECT_TIMEOUT_MS,
  shellQuote,
  effectiveUserOf,
  switchUserOf,
  remoteDirNameOf,
  execWithClient,
  withTempConnection,
  connect,
  disconnect,
  testConnection,
  upload,
  uploadFiles,
  createRemoteDir,
  assertTrustedDir,
  writeRemoteFile,
};
