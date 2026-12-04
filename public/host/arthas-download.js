/**
 * @file Arthas 完整包的下载与推送安装（CommonJS，preload 侧）
 *
 * 入口文件：preload.js require 的是这个路径，不能挪动（实施约定 §2 的目录树已固定）。
 * 实现按职责拆到同目录的 arthas-download/ 下，每个文件都在 300 行以内：
 *   versions.js  版本列表（官方接口、语义版本排序）
 *   download.js  完整包的下载（镜像顺序、重定向、代理隧道、完整性校验、进度推送）
 *   packages.js  本地包库（包列表与下载日期）
 *   install.js   推送安装（上传、解压、三个 jar 的校验、boot jar 的复制）
 *   net/         发请求的实现（http-client.js）与 HTTP 代理的 CONNECT 隧道（proxy.js）
 *
 * 行为以实施约定 §5.7 为准。两处副作用都做成可注入的依赖：
 * - 「发请求」：HttpClient（真实实现见 net/http-client.js）；
 * - 「执行远程命令」：RemoteOps（真实实现接 host/ssh/exec-channel.js）。
 * 单测用假实现覆盖镜像切换、代理、校验失败、解压回退到 jar、已装同版本跳过、boot jar 不覆盖。
 * 下载进度经 host/event-bridge.js 的 emitDownload 推送。
 */

const versions = require('./arthas-download/versions.js');
const download = require('./arthas-download/download.js');
const packages = require('./arthas-download/packages.js');
const install = require('./arthas-download/install.js');
const { createHttpClient } = require('./arthas-download/net/http-client.js');
const { ensureDataDir } = require('./local-files.js');
const { emitDownload } = require('./event-bridge.js');

/** 单次 HTTP 请求的超时上限（毫秒）：完整包有 19MB 左右，慢网时给足时间 */
const DOWNLOAD_TIMEOUT_MS = 600000;
/**
 * 版本列表请求的超时上限（毫秒）：只是拿一串版本号，不该用下载的 10 分钟
 *
 * 内网常常访问不到 arthas.aliyun.com，用下载的超时会让版本下拉一直空着，
 * 界面看着像卡死了。十秒还拿不到就放弃，让用户手动填版本号。
 */
const VERSIONS_TIMEOUT_MS = 10000;
/** 响应体大小上限（字节）：128MB 足够覆盖完整包，同时防止异常响应占满内存 */
const MAX_DOWNLOAD_BYTES = 128 * 1024 * 1024;
/** 推送安装的超时上限（毫秒）：连接、上传、解压、校验、复制这一整段都在它之内；不能沿用通道的 120 秒（慢网上传没完就超时），对齐下载侧的 10 分钟 */
const REMOTE_TIMEOUT_MS = 600000;

/**
 * 下载镜像
 * @typedef {'aliyun' | 'center' | 'github'} ArthasMirror
 */
/**
 * 下载进度事件（与契约的 DownloadEvent 同形，字段不能增减）
 * @typedef {object} DownloadEvent
 * @property {string} version - 版本号
 * @property {number} received - 已收字节数
 * @property {number} total - 总字节数
 * @property {boolean} done - 是否完成
 * @property {string | null} error - 失败原因
 * @property {'download' | 'push'} stage - 阶段：本机下载或推送到服务器
 * @property {string | null} serverId - 推送时的目标服务器，本机下载时为 null
 * @property {string | null} serverName - 推送时的目标服务器名称，本机下载时为 null
 * @property {ArthasMirror | null} mirror - 本次使用的镜像，推送时为 null
 */
/**
 * 版本列表的结果（与契约同形）
 * @typedef {object} VersionsResult
 * @property {boolean} ok - 是否成功
 * @property {string[]} versions - 版本号，从新到旧
 * @property {string | null} error - 失败原因
 */
/**
 * 下载结果（与契约同形）
 * @typedef {object} DownloadResult
 * @property {boolean} ok - 是否成功
 * @property {string} path - 成功时的包路径
 * @property {string | null} error - 失败原因
 */
/**
 * 依赖（可注入：单测用假实现替换真实的网络与 SSH）
 * @typedef {object} ServiceDeps
 * @property {import('./arthas-download/net/http-client.js').HttpClient} http - 发请求的能力
 * @property {import('./arthas-download/net/http-client.js').HttpClient} [versionsHttp] - 查版本列表用的发请求能力（超时短）；不给就用 http
 * @property {import('./arthas-download/install.js').RemoteOps} remote - 执行远端命令的能力
 * @property {() => Promise<string>} prepareDataDir - 确保插件数据目录存在并返回它
 * @property {(progress: DownloadEvent) => void} emit - 进度事件回调
 */
/**
 * 四个对外能力的集合（与契约 HostServices 的对应项同形）
 * @typedef {object} DownloadServices
 * @property {(proxy: string | null) => Promise<VersionsResult>} listArthasVersions - 查询官方版本列表
 * @property {(version: string, mirror: ArthasMirror, proxy: string | null) => Promise<DownloadResult>} downloadArthas - 下载完整包
 * @property {() => Promise<import('./arthas-download/packages.js').LocalPackage[]>} listLocalPackages - 列出本地包库
 * @property {(version: string, servers: import('./arthas-download/install.js').InstallTarget[]) => Promise<import('./arthas-download/install.js').PushResult[]>} pushArthas - 推送并安装
 */
/**
 * 取错误信息
 * @param {unknown} err - 捕获到的错误
 * @returns {string} 错误文本
 */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * 规范化版本号：界面已经校验过一次，但 preload 是可信边界必须再校验，否则下载路径与远端安装目录都可能被 ../ 穿越
 * @param {unknown} version - 调用方传入的版本号
 * @returns {string | null} 合法的 x.y.z 版本号；非法时为 null
 */
const normalizeVersion = (version) => {
  if (typeof version !== 'string') return null;
  const normalized = version.trim();
  return versions.VERSION_PATTERN.test(normalized) ? normalized : null;
};

/**
 * 为每台目标服务器生成同一条失败结果（纯函数，不改入参）
 * @param {import('./arthas-download/install.js').InstallTarget[]} servers - 目标服务器
 * @param {string} error - 失败原因
 * @returns {import('./arthas-download/install.js').PushResult[]} 每台服务器一条失败结果
 */
const failedPushResults = (servers, error) =>
  servers.map((server) => ({ serverId: server.id, ok: false, skipped: false, error }));

/**
 * 创建四个对外能力
 * @param {ServiceDeps} deps - 依赖
 * @returns {DownloadServices} 四个能力
 */
const createServices = (deps) => {
  /**
   * 查询官方版本列表
   * @param {string | null} proxy - HTTP 代理地址，不用代理时为 null
   * @returns {Promise<VersionsResult>} 版本列表
   */
  const listArthasVersions = async (proxy) => {
    try {
      // 版本列表走短超时的通道：拉不到要尽快放弃，别让界面干等下载那么久
      const list = await versions.listVersions(deps.versionsHttp ?? deps.http, proxy);
      return { ok: true, versions: list, error: null };
    } catch (err) {
      return { ok: false, versions: [], error: messageOf(err) };
    }
  };

  /**
   * 下载指定版本的完整包到插件数据目录
   * @param {string} version - 版本号，如 3.7.3
   * @param {ArthasMirror} mirror - 首选镜像
   * @param {string | null} proxy - HTTP 代理地址，不用代理时为 null
   * @returns {Promise<DownloadResult>} 下载结果
   */
  const downloadArthas = async (version, mirror, proxy) => {
    const normalized = normalizeVersion(version);
    if (normalized === null) {
      return { ok: false, path: '', error: '版本号格式不对，应为 x.y.z（例如 3.7.3）' };
    }
    try {
      const dataDir = await deps.prepareDataDir();
      const outcome = await download.downloadPackage({
        version: normalized,
        mirror,
        proxy,
        dataDir,
        http: deps.http,
        onProgress: (progress) => {
          deps.emit({
            version: progress.version,
            received: progress.received,
            total: progress.total,
            done: progress.done,
            error: progress.error,
            stage: 'download',
            serverId: null,
            serverName: null,
            mirror: /** @type {ArthasMirror | null} */ (progress.mirror),
          });
        },
      });
      if (!outcome.ok) return { ok: false, path: '', error: outcome.error };
      // 只有真的下载了才记下载时间：本地已有同版本的包时不该把日期刷新。
      // 元数据写入失败不改变「包已经完整落盘」这个事实，列表里暂时显示未知日期即可。
      if (outcome.downloaded) {
        try {
          packages.rememberPackage(dataDir, normalized, outcome.size, Date.now());
        } catch {
          /* 包已成功改名，元数据只是展示增强，不能把下载结果改判为失败 */
        }
      }
      return { ok: true, path: outcome.path, error: null };
    } catch (err) {
      const error = messageOf(err);
      deps.emit({
        version: normalized,
        received: 0,
        total: 0,
        done: false,
        error,
        stage: 'download',
        serverId: null,
        serverName: null,
        mirror,
      });
      return { ok: false, path: '', error };
    }
  };

  /**
   * 列出本地包库里已下载的完整包
   * @returns {Promise<import('./arthas-download/packages.js').LocalPackage[]>} 包列表
   */
  const listLocalPackages = async () => {
    const dataDir = await deps.prepareDataDir();
    return packages.listPackages(dataDir);
  };

  /**
   * 把完整包推送并安装到所选服务器（逐台串行）
   * @param {string} version - 版本号
   * @param {import('./arthas-download/install.js').InstallTarget[]} servers - 目标服务器
   * @returns {Promise<import('./arthas-download/install.js').PushResult[]>} 每台服务器的结果
   */
  const pushArthas = async (version, servers) => {
    if (servers.length === 0) return [];
    const normalized = normalizeVersion(version);
    if (normalized === null) {
      return failedPushResults(servers, '版本号格式不对，应为 x.y.z（例如 3.7.3）');
    }
    /** @type {string} */
    let dataDir;
    try {
      dataDir = await deps.prepareDataDir();
    } catch (err) {
      return failedPushResults(servers, messageOf(err));
    }
    const pkg = packages.findPackage(dataDir, normalized);
    if (pkg === null) {
      return failedPushResults(servers, `本地包库中没有 ${normalized} 的完整包，请先下载`);
    }
    /** @type {import('./arthas-download/install.js').PushResult[]} */
    const results = [];
    for (const server of servers) {
      try {
        results.push(
          await install.installToServer({
            server,
            version: normalized,
            packagePath: pkg.path,
            size: pkg.size,
            remote: deps.remote,
            timeoutMs: REMOTE_TIMEOUT_MS,
            onProgress: (progress) => {
              deps.emit({
                version: normalized,
                received: progress.received,
                total: progress.total,
                done: progress.done,
                error: progress.error,
                stage: 'push',
                serverId: server.id,
                serverName: server.name,
                mirror: null,
              });
            },
          }),
        );
      } catch (err) {
        // installToServer 自己会收敛异常；这里再兜一层，确保单台异常不会中断后续服务器。
        const error = messageOf(err);
        results.push({ serverId: server.id, ok: false, skipped: false, error });
        deps.emit({
          version: normalized,
          received: 0,
          total: pkg.size,
          done: false,
          error,
          stage: 'push',
          serverId: server.id,
          serverName: server.name,
          mirror: null,
        });
      }
    }
    return results;
  };

  return { listArthasVersions, downloadArthas, listLocalPackages, pushArthas };
};

/** 默认依赖：真实网络 + 真实 SSH 通道 + 插件数据目录 */
const defaultDeps = {
  http: createHttpClient(DOWNLOAD_TIMEOUT_MS, MAX_DOWNLOAD_BYTES),
  // 版本列表单独一条通道：超时短，拉不到就快速放弃（内网访问不到官方地址是常事）
  versionsHttp: createHttpClient(VERSIONS_TIMEOUT_MS, MAX_DOWNLOAD_BYTES),
  remote: install.createDefaultRemoteOps(),
  prepareDataDir: ensureDataDir,
  emit: emitDownload,
};

/** 默认依赖下的四个能力（preload.js 挂的就是这一份） */
const services = createServices(defaultDeps);

module.exports = {
  listArthasVersions: services.listArthasVersions,
  downloadArthas: services.downloadArthas,
  listLocalPackages: services.listLocalPackages,
  pushArthas: services.pushArthas,
  // 下面这些给单测与后续扩展用：createServices 用来注入假实现
  createServices,
  defaultDeps,
  DOWNLOAD_TIMEOUT_MS,
  VERSIONS_TIMEOUT_MS,
  REMOTE_TIMEOUT_MS,
  // 子模块：下载组实现时直接用，不必再 require 一遍
  versions,
  download,
  packages,
  install,
};
