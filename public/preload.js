/**
 * @file Java 热更新插件预加载脚本（CommonJS，运行于 ZTools / uTools 宿主环境）
 *
 * 职责（保持精简，复杂逻辑都在 public/host/ 下的模块中）：
 * 1. 宿主平台适配：ZTools 全局对象为 ztools，uTools 为 utools，两者 API 形态一致，
 *    在 ZTools 环境下挂载 utools 别名，渲染进程代码无需感知宿主差异。
 * 2. 按接口契约（src/types/host.d.ts 的 HostServices）把全部能力挂到 window.services。
 *    渲染进程通过 document CustomEvent（hr:log / hr:node / hr:download）接收进度推送，
 *    事件统一由 host/event-bridge.js 派发。
 *
 * 本文件与 host/ 模块不参与打包、压缩、混淆（ZTools 规定），随构建原样进入 dist/。
 */

// ---- 宿主平台适配（uTools / ZTools 双平台兼容）----
if (typeof window.utools === 'undefined' && typeof window.ztools !== 'undefined') {
  window.utools = window.ztools;
}

const desktop = require('./host/desktop.js');
const localFiles = require('./host/local-files.js');
const { testConnection: execTestConnection, DEFAULT_CONNECT_TIMEOUT_MS } = require('./host/ssh/exec-channel.js');
const arthasRemote = require('./host/arthas/arthas-remote.js');
const pipeline = require('./host/pipeline.js');
const arthasDownload = require('./host/arthas-download.js');

/**
 * 测试连接：契约里只有服务器配置一个参数，超时用 exec 通道的默认值
 * @param {object} server - 服务器配置（ServerConfig）
 * @returns {Promise<{ok: boolean}>}
 */
const testConnection = (server) => execTestConnection(server, DEFAULT_CONNECT_TIMEOUT_MS);

/**
 * 用系统文件管理器打开插件数据目录
 * 契约约定没有返回值，失败原因只能打到控制台
 */
const openDataDir = () => {
  localFiles
    .ensureDataDir()
    .then((dir) => desktop.openPath(dir))
    .then((message) => {
      if (message) console.error(`[preload] 打开数据目录失败：${message}`);
    })
    .catch((err) => {
      console.error(`[preload] 打开数据目录失败：${err.message}`);
    });
};

// ---- 暴露给渲染进程的能力白名单（键名与 HostServices 一一对应，不要多挂内部函数）----
window.services = {
  /** 读取系统剪贴板纯文本内容（进入插件时识别 .java 路径用） */
  readClipboard: desktop.readClipboard,
  /** 文件是否存在（粘贴路径、恢复上次选择的文件时校验） */
  fileExists: localFiles.fileExists,
  /** 读一个文本文件的内容（热更页的「刷新」重新读一遍 .java）；读不到时为 null */
  readTextFile: localFiles.readTextFile,
  /** 只读探测：进程列表 + java / arthas / boot jar / unzip */
  probe: arthasRemote.probe,
  /** 测试连接：仅验证凭据与可达性 */
  testConnection,
  /** 列出工程根目录下含 src/main/java 的子目录（相对路径，最深两层） */
  scanModules: localFiles.scanModules,
  /** 编译 → 上传 →（有生产节点时）取差异 */
  prepare: pipeline.prepare,
  /** 按节点串行 retransform，失败即停 */
  execute: pipeline.execute,
  /** 中止：编译中则结束 mvn；节点循环中则当前节点做完即停 */
  cancelRun: pipeline.cancelRun,
  /** 放弃一个批次：只取差异、不执行热更新时清掉批次登记 */
  discardRun: pipeline.discardRun,
  /** 查询官方版本列表 */
  listArthasVersions: arthasDownload.listArthasVersions,
  /** 下载指定版本的完整包到插件数据目录 */
  downloadArthas: arthasDownload.downloadArthas,
  /** 列出本地包库里已下载的完整包 */
  listLocalPackages: arthasDownload.listLocalPackages,
  /** 把完整包推送并安装到所选服务器 */
  pushArthas: arthasDownload.pushArthas,
  openDataDir,
};
