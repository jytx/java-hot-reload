/**
 * @file 本地包库（CommonJS，preload 侧，下载组）
 *
 * 包库在插件数据目录的 arthas/ 下：每个版本一个 arthas-packaging-<版本>-bin.zip。
 * 界面上要显示每个包的「12-02」这样的下载日期，所以这里记一份同名的元数据文件（JSON）。
 *
 * 目录里实际存在的 zip 才是准的：元数据只补下载时间与大小，缺了也不影响包可用。
 */

const fs = require('fs');
const path = require('path');
const { isCompleteZipFile } = require('./download.js');

/** 元数据文件名：与包同目录，记下每个包的下载时间与大小 */
const META_FILE = 'packages.json';

/** 包文件名的形状：arthas-packaging-<版本>-bin.zip */
const PACKAGE_FILE_PATTERN = /^arthas-packaging-(\d+\.\d+\.\d+)-bin\.zip$/;

/**
 * 本地包库里的一个包
 * @typedef {object} LocalPackage
 * @property {string} version - 版本号
 * @property {string} path - 包的绝对路径
 * @property {number} size - 字节数
 * @property {number | null} downloadedAt - 下载完成时间（毫秒时间戳），未知时为 null
 */

/**
 * 元数据文件的路径
 * @param {string} dataDir - 插件数据目录
 * @returns {string} 绝对路径
 */
const metaPath = (dataDir) => path.join(dataDir, 'arthas', META_FILE);

/**
 * 读元数据：文件不存在或坏了都当作空库
 * @param {string} dataDir - 插件数据目录
 * @returns {{ version: string, size: number, downloadedAt: number }[]} 各个包的元数据
 */
const readMeta = (dataDir) => {
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath(dataDir), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item !== null && typeof item === 'object' && typeof item.version === 'string');
  } catch {
    return [];
  }
};

/**
 * 写元数据
 * @param {string} dataDir - 插件数据目录
 * @param {{ version: string, size: number, downloadedAt: number }[]} meta - 各个包的元数据
 */
const writeMeta = (dataDir, meta) => {
  fs.writeFileSync(metaPath(dataDir), JSON.stringify(meta, null, 2));
};

/**
 * 列出本地包库里已下载的完整包（以目录里实际存在的 zip 为准）
 * @param {string} dataDir - 插件数据目录
 * @returns {LocalPackage[]} 包列表，按下载时间从新到旧
 */
const listPackages = (dataDir) => {
  const dir = path.join(dataDir, 'arthas');
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const meta = new Map(readMeta(dataDir).map((item) => [item.version, item]));
  /** @type {LocalPackage[]} */
  const packages = [];
  for (const entry of entries) {
    const matched = PACKAGE_FILE_PATTERN.exec(entry);
    if (matched === null) continue;
    const version = matched[1];
    const file = path.join(dir, entry);
    if (!isCompleteZipFile(file)) continue;
    const stat = fs.statSync(file);
    const item = meta.get(version);
    packages.push({
      version,
      path: file,
      // 大小以磁盘上的真实文件为准，元数据只补下载时间，避免旧元数据误导进度条。
      size: stat.size,
      downloadedAt: item !== undefined && typeof item.downloadedAt === 'number' ? item.downloadedAt : null,
    });
  }
  return packages.sort((left, right) => (right.downloadedAt ?? 0) - (left.downloadedAt ?? 0));
};

/**
 * 找某个版本的本地包
 * @param {string} dataDir - 插件数据目录
 * @param {string} version - 版本号
 * @returns {LocalPackage | null} 找到了返回它，没有返回 null
 */
const findPackage = (dataDir, version) => listPackages(dataDir).find((item) => item.version === version) ?? null;

/**
 * 记下一个包（下载完成后调用）
 * @param {string} dataDir - 插件数据目录
 * @param {string} version - 版本号
 * @param {number} size - 字节数
 * @param {number} downloadedAt - 下载完成时间（毫秒时间戳）
 */
const rememberPackage = (dataDir, version, size, downloadedAt) => {
  const meta = readMeta(dataDir).filter((item) => item.version !== version);
  meta.push({ version, size, downloadedAt });
  meta.sort((left, right) => right.downloadedAt - left.downloadedAt);
  writeMeta(dataDir, meta);
};

module.exports = {
  META_FILE,
  PACKAGE_FILE_PATTERN,
  metaPath,
  readMeta,
  writeMeta,
  listPackages,
  findPackage,
  rememberPackage,
};
