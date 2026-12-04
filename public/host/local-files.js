/**
 * @file 本机文件能力（CommonJS，preload 侧共享模块）：文件是否存在、扫描模块目录、插件数据目录
 *
 * 都是只读或只建目录的操作，不改动用户工程里的文件。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

/** 插件数据目录：<用户主目录>/.ztools/java-hot-reload（Arthas 完整包下载到其下的 arthas/） */
const PLUGIN_DATA_DIR = path.join(os.homedir(), '.ztools', 'java-hot-reload');

/** 模块目录的判定标志：直接含 src/main/java 的子目录才算一个可热更新的模块 */
const MODULE_MARKER = ['src', 'main', 'java'];

/** 扫描时不下探的目录：依赖目录体量大且不含模块，target / out / dist 是构建产物，src 不是模块根 */
const SKIP_DIRS = new Set(['node_modules', 'target', 'out', 'dist', 'src']);

/** 目录是否值得下探：隐藏目录（.git 等）与 SKIP_DIRS 里的都跳过
 * @param {string} name - 目录名
 * @returns {boolean} 是否下探
 */
const shouldDescend = (name) => !name.startsWith('.') && !SKIP_DIRS.has(name);

/**
 * 路径是否是一个已存在的目录
 * @param {string} target - 要检查的路径
 * @returns {Promise<boolean>} 是目录返回 true
 */
const isDirectory = async (target) => {
  try {
    return (await fs.promises.stat(target)).isDirectory();
  } catch {
    return false;
  }
};

/**
 * 文件是否存在（只认普通文件；目录、不存在、无权限都返回 false）
 * @param {string} target - 要检查的路径
 * @returns {Promise<boolean>} 是普通文件返回 true
 */
const fileExists = async (target) => {
  try {
    return (await fs.promises.stat(target)).isFile();
  } catch {
    return false;
  }
};

/**
 * 读一个文本文件的内容（UTF-8）。读不到（不存在、没权限、是目录）时返回 null。
 * 只读不写：热更新页的「刷新」靠它重新读一遍 .java，按内容里的 package 与类名修正类全名。
 * @param {string} target - 要读的文件路径
 * @returns {Promise<string | null>} 文件内容；读不到时为 null
 */
const readTextFile = async (target) => {
  try {
    return await fs.promises.readFile(target, 'utf8');
  } catch {
    return null;
  }
};

/**
 * 列出 rootPath 下「直接包含 marker 各级子目录」的子目录，返回相对 rootPath 的路径，最深 maxDepth 层
 * @param {string} rootPath - 工程根目录
 * @param {string[]} marker - 判定标志的各级目录名，如 ['src', 'main', 'java']
 * @param {number} maxDepth - 最深到第几层（1 = 只看直接子目录）
 * @returns {Promise<string[]>} 相对路径，按字典序排好
 */
const scanDirsContaining = async (rootPath, marker, maxDepth) => {
  /** @type {string[]} */
  const found = [];
  /**
   * 递归下探一层
   * @param {string} absDir - 当前目录的绝对路径
   * @param {string} relDir - 相对 rootPath 的路径
   * @param {number} depth - 当前深度
   * @returns {Promise<void>} 递归完成后落定
   */
  const visit = async (absDir, relDir, depth) => {
    let entries;
    try {
      entries = await fs.promises.readdir(absDir, { withFileTypes: true });
    } catch {
      // 没有权限之类读不了的子目录直接跳过，不让个别目录打断整个扫描
      return;
    }
    for (const entry of entries) {
      // 符号链接在 withFileTypes 下不算目录，一并跳过，避免链接成环
      if (!entry.isDirectory()) continue;
      if (!shouldDescend(entry.name)) continue;
      const abs = path.join(absDir, entry.name);
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (await isDirectory(path.join(abs, ...marker))) found.push(rel);
      if (depth + 1 < maxDepth) await visit(abs, rel, depth + 1);
    }
  };
  await visit(rootPath, '', 0);
  return found.sort();
};

/**
 * 列出工程根目录下含 src/main/java 的子目录（相对路径，最深两层），供项目页的「扫描模块」使用
 * @param {string} rootPath - 工程根目录
 * @returns {Promise<{ moduleDirs: string[] }>}
 * @throws {Error} 工程根目录不存在或不是目录
 */
const scanModules = async (rootPath) => {
  if (!(await isDirectory(rootPath))) {
    throw new Error(`工程根目录不存在或不是目录：${rootPath}`);
  }
  return { moduleDirs: await scanDirsContaining(rootPath, MODULE_MARKER, 2) };
};

/** 确保插件数据目录存在（递归创建），返回目录路径 */
const ensureDataDir = async () => {
  await fs.promises.mkdir(PLUGIN_DATA_DIR, { recursive: true });
  return PLUGIN_DATA_DIR;
};

module.exports = {
  PLUGIN_DATA_DIR,
  MODULE_MARKER,
  shouldDescend,
  fileExists,
  readTextFile,
  scanDirsContaining,
  scanModules,
  ensureDataDir,
};
