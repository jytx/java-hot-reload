/**
 * @file Arthas 完整包的下载（CommonJS，preload 侧，下载组）
 *
 * 行为以实施约定 §5.7 为准：
 * - 完整包按镜像顺序依次尝试：aliyun → center → github；
 * - 用 Node 的 https 实现（宿主 Node 16 没有 fetch），跟随重定向（最多 5 次）；
 * - 代理为 HTTP 代理时先发 CONNECT 建隧道；
 * - 下载到 <数据目录>/arthas/arthas-packaging-<版本>-bin.zip.part，
 *   完成后校验前 4 字节为 PK\x03\x04 且大小等于 Content-Length，再改名；
 * - 进度经 host/event-bridge.js 的 emitDownload 推送（由入口层转成本插件的进度回调）。
 *
 * 「发请求」是可注入的依赖：真实实现见同目录的 net/http-client.js，单测用假实现替换。
 */

const fs = require('fs');
const path = require('path');
const { MAX_REDIRECTS } = require('./net/http-client.js');

/**
 * 镜像名（与契约的 ArthasMirror 同形）
 * @typedef {'aliyun' | 'center' | 'github'} MirrorName
 */

/**
 * 三个镜像的下载地址模板（按尝试顺序）
 * @type {Readonly<Record<MirrorName, (version: string) => string>>}
 */
const MIRRORS = Object.freeze({
  aliyun: (/** @type {string} */ version) => `https://arthas.aliyun.com/download/${version}?mirror=aliyun`,
  center: (/** @type {string} */ version) => `https://repo1.maven.org/maven2/com/taobao/arthas/arthas-packaging/${version}/arthas-packaging-${version}-bin.zip`,
  github: (/** @type {string} */ version) => `https://github.com/alibaba/arthas/releases/download/arthas-all-${version}/arthas-packaging-${version}-bin.zip`,
});

/** 按顺序尝试的镜像列表 */
const MIRROR_ORDER = Object.freeze(/** @type {MirrorName[]} */ (['aliyun', 'center', 'github']));

/** zip 文件的头四个字节 */
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** zip 中央目录结束记录（EOCD）的签名 */
const ZIP_EOCD_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
/** EOCD 的固定长度（不含注释） */
const ZIP_EOCD_MIN_LENGTH = 22;

/**
 * 某个版本在本地包库里的文件名
 * @param {string} version - 版本号
 * @returns {string} 文件名
 */
const packageFileName = (version) => `arthas-packaging-${version}-bin.zip`;

/**
 * 某个版本在本地包库里的完整路径（数据目录由调用方传入）
 * @param {string} dataDir - 插件数据目录
 * @param {string} version - 版本号
 * @returns {string} 绝对路径
 */
const packagePath = (dataDir, version) => path.join(dataDir, 'arthas', packageFileName(version));

/**
 * 下载中的临时文件名（.part 后缀：下载没完成时不会与正式包混淆）
 * @param {string} dataDir - 插件数据目录
 * @param {string} version - 版本号
 * @returns {string} 绝对路径
 */
const partialPath = (dataDir, version) => `${packagePath(dataDir, version)}.part`;

/**
 * 校验下载下来的内容是不是完整的 zip：前 4 字节是 PK\x03\x04，且大小与期望一致
 * @param {Buffer} content - 下载到的内容
 * @param {number} expectedSize - 期望的字节数（Content-Length；未知时传 -1 表示不校验大小）
 * @returns {boolean} 是否完整
 */
const isCompleteZip = (content, expectedSize) => {
  if (content.length < ZIP_EOCD_MIN_LENGTH) return false;
  if (expectedSize >= 0 && content.length !== expectedSize) return false;
  if (!content.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)) return false;
  // 从后向前找 EOCD：注释最长 65535 字节，所以只需要扫描最后这么多字节。
  const earliest = Math.max(0, content.length - ZIP_EOCD_MIN_LENGTH - 0xffff);
  for (let offset = content.length - ZIP_EOCD_MIN_LENGTH; offset >= earliest; offset -= 1) {
    if (!content.subarray(offset, offset + 4).equals(ZIP_EOCD_MAGIC)) continue;
    const commentLength = content.readUInt16LE(offset + 20);
    if (offset + ZIP_EOCD_MIN_LENGTH + commentLength !== content.length) continue;
    const diskNumber = content.readUInt16LE(offset + 4);
    const centralDisk = content.readUInt16LE(offset + 6);
    const entriesOnDisk = content.readUInt16LE(offset + 8);
    const entryCount = content.readUInt16LE(offset + 10);
    const centralSize = content.readUInt32LE(offset + 12);
    const centralOffset = content.readUInt32LE(offset + 16);
    if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount || entryCount === 0) continue;
    if (centralOffset + centralSize !== offset) continue;
    return true;
  }
  return false;
};

/**
 * 校验磁盘上的包文件是否仍是完整 zip（目录、坏文件、截断文件都不算）
 * @param {string} file - 包文件路径
 * @returns {boolean} 文件存在且结构完整时为 true
 */
const isCompleteZipFile = (file) => {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    return isCompleteZip(fs.readFileSync(file), stat.size);
  } catch {
    return false;
  }
};

/**
 * 确保下载目录存在
 * @param {string} dataDir - 插件数据目录
 * @returns {string} arthas 包目录
 */
const ensurePackageDir = (dataDir) => {
  const dir = path.join(dataDir, 'arthas');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

/**
 * 依次尝试的镜像顺序：用户选的镜像优先，其余按 aliyun → center → github 回退
 * @param {string} preferred - 用户在界面上选的镜像
 * @returns {MirrorName[]} 依次尝试的镜像
 */
const mirrorSequence = (preferred) => {
  const known = MIRROR_ORDER.find((name) => name === preferred);
  if (known === undefined) return [...MIRROR_ORDER];
  return [known, ...MIRROR_ORDER.filter((name) => name !== known)];
};

/**
 * 下载过程中的进度
 * @typedef {object} DownloadProgress
 * @property {string} version - 版本号
 * @property {number} received - 已收字节数
 * @property {number} total - 总字节数（服务端没给 Content-Length 时为 0）
 * @property {boolean} done - 是否已完成
 * @property {string | null} error - 失败原因
 * @property {MirrorName | null} mirror - 本次使用的镜像
 */

/**
 * 下载请求
 * @typedef {object} DownloadRequest
 * @property {string} version - 版本号
 * @property {string} mirror - 首选镜像
 * @property {string | null} proxy - HTTP 代理地址，不用代理时传 null
 * @property {string} dataDir - 插件数据目录
 * @property {import('./net/http-client.js').HttpClient} http - HTTP 客户端（可注入）
 * @property {(progress: DownloadProgress) => void} onProgress - 进度回调
 */

/**
 * 下载结果
 * @typedef {object} DownloadOutcome
 * @property {boolean} ok - 是否成功
 * @property {string} path - 成功时的包路径
 * @property {number} size - 成功时的字节数
 * @property {boolean} downloaded - 这次是不是真的下载了（本地已有同版本的包时为 false）
 * @property {string | null} error - 失败原因
 * @property {string | null} mirror - 实际用上的镜像
 */

/**
 * 取错误信息
 * @param {unknown} err - 捕获到的错误
 * @returns {string} 错误文本
 */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/**
 * 删掉没下完的临时文件
 * @param {string} file - 临时文件路径
 */
const removePartial = (file) => {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* 删不掉就算了：下次下载会覆盖它 */
  }
};

/**
 * 下载完整包并落盘：镜像依次尝试，全部失败才算失败
 * @param {DownloadRequest} request - 下载请求
 * @returns {Promise<DownloadOutcome>} 下载结果
 */
const downloadPackage = async (request) => {
  const { version, dataDir } = request;
  const target = packagePath(dataDir, version);
  // 本地已经有这个版本的完整包才跳过；坏文件不能因为“文件名存在”就被当成可推送包。
  if (fs.existsSync(target) && isCompleteZipFile(target)) {
    const size = fs.statSync(target).size;
    const mirror = /** @type {MirrorName | null} */ (request.mirror);
    request.onProgress({ version, received: size, total: size, done: true, error: null, mirror });
    return { ok: true, path: target, size, downloaded: false, error: null, mirror: null };
  }
  ensurePackageDir(dataDir);
  const partial = partialPath(dataDir, version);
  /** @type {string[]} */
  const failures = [];
  for (const mirror of mirrorSequence(request.mirror)) {
    const url = MIRRORS[mirror](version);
    try {
      const result = await request.http.getFile(url, request.proxy, (received, total) => {
        request.onProgress({ version, received, total, done: false, error: null, mirror });
      });
      // 服务端没给 Content-Length 时不校验大小，只校验 zip 的头四个字节
      const expectedSize = result.total > 0 ? result.total : -1;
      if (!isCompleteZip(result.content, expectedSize)) {
        throw new Error(
          `内容不完整：期望 ${expectedSize < 0 ? '未知' : expectedSize} 字节，实际 ${result.content.length} 字节，且不是合法的 zip`,
        );
      }
      fs.writeFileSync(partial, result.content);
      fs.renameSync(partial, target);
      request.onProgress({
        version,
        received: result.content.length,
        total: result.content.length,
        done: true,
        error: null,
        mirror,
      });
      return { ok: true, path: target, size: result.content.length, downloaded: true, error: null, mirror };
    } catch (err) {
      failures.push(`${mirror}：${messageOf(err)}`);
      removePartial(partial);
    }
  }
  const error = `三个镜像都下载失败（${failures.join('；')}）`;
  request.onProgress({ version, received: 0, total: 0, done: false, error, mirror: null });
  return { ok: false, path: '', size: 0, downloaded: false, error, mirror: null };
};

module.exports = {
  MIRRORS,
  MIRROR_ORDER,
  ZIP_MAGIC,
  ZIP_EOCD_MAGIC,
  MAX_REDIRECTS,
  packageFileName,
  packagePath,
  partialPath,
  isCompleteZip,
  isCompleteZipFile,
  ensurePackageDir,
  mirrorSequence,
  messageOf,
  downloadPackage,
};
