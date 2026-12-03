/**
 * @file 依赖 classpath 的生成与缓存（CommonJS，preload 侧）
 *
 * javac 精确编译需要模块的依赖 classpath（依赖 jar + reactor 内其它模块的产物）。
 * mvn 不会把这个 classpath 落盘，只能用 `mvn dependency:build-classpath` 单独生成一次
 * （实测 9 秒）。生成后按「工程 + 模块」缓存起来，之后直接读缓存。
 *
 * 缓存什么时候失效：模块的 pom.xml 变了（依赖改了）就还用旧 classpath，
 * javac 会缺依赖而编译失败 —— 失败会回退到 mvn 编译（见 pipeline.js），
 * 所以不会出错，只是那一次慢一点。这里按 pom.xml 的修改时间判断要不要重新生成。
 *
 * 缓存放在插件数据目录下（~/.ztools/java-hot-reload/cache/classpath/），
 * 不污染用户的工程目录。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { compile } = require('./local-build.js');

/** 缓存目录名（在插件数据目录下） */
const CACHE_DIR_NAME = 'classpath';

/**
 * 「工程 + 模块」的唯一标识：同一个工程里的同名模块是两份 classpath，要分开缓存
 * @param {string} rootPath - 工程根目录
 * @param {string} moduleDir - 模块目录（相对工程根目录）
 * @returns {string} 标识
 */
const cacheKeyOf = (rootPath, moduleDir) =>
  crypto.createHash('sha1').update(`${rootPath}\u0000${moduleDir}`).digest('hex');

/**
 * 读缓存：文件不存在或内容不是预期的结构时返回 null
 * @param {string} cacheFile - 缓存文件路径
 * @returns {{pomMtime: number, classpath: string, error: string | null} | null} 缓存内容；没有时为 null
 */
const readCache = (cacheFile) => {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = /** @type {{pomMtime?: unknown, classpath?: unknown, error?: unknown}} */ (parsed);
  if (typeof record.pomMtime !== 'number') return null;
  // 先看失败标记：失败时 classpath 存的是空串，不能被下面那个分支当成「生成成功」
  if (typeof record.error === 'string' && record.error !== '') {
    return { pomMtime: record.pomMtime, classpath: '', error: record.error };
  }
  if (typeof record.classpath === 'string') {
    return { pomMtime: record.pomMtime, classpath: record.classpath, error: null };
  }
  return null;
};

/**
 * 写缓存
 * @param {string} cacheFile - 缓存文件路径
 * @param {{pomMtime: number, classpath: string, error: string | null}} value - 缓存内容
 * @returns {void}
 */
const writeCache = (cacheFile, value) => {
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(value), 'utf8');
};

/**
 * 文件的修改时间；读不到时返回 0
 * @param {string} filePath - 文件路径
 * @returns {number} 修改时间（毫秒）
 */
const mtimeOf = (filePath) => {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * 算出模块的依赖 classpath
 *
 * @param {object} options - 参数
 * @param {{rootPath: string, mvnPath: string, mvnArgs: string[], javaHome: string}} options.project - 项目配置
 * @param {string} options.moduleDir - 模块目录（相对工程根目录）
 * @param {string} options.dataDir - 插件数据目录（缓存放这里）
 * @param {(line: string) => void} options.onLine - 日志回调
 * @param {import('./local-build.js').SpawnFn} options.spawn - 进程启动函数（测试可注入）
 * @param {NodeJS.ProcessEnv} options.env - 进程环境变量
 * @param {number} options.timeoutMs - 超时上限（毫秒）
 * @returns {Promise<{classpath: string, cached: boolean}>} classpath 与是否来自缓存
 * @throws {Error} 生成 classpath 失败（mvn 跑不通）
 */
const resolveClasspathOf = async (options) => {
  const cacheDir = path.join(options.dataDir, 'cache', CACHE_DIR_NAME);
  const cacheFile = path.join(cacheDir, `${cacheKeyOf(options.project.rootPath, options.moduleDir)}.json`);
  const pomPath = path.join(options.project.rootPath, options.moduleDir, 'pom.xml');
  const pomMtime = mtimeOf(pomPath);

  const cached = readCache(cacheFile);
  if (cached !== null && cached.pomMtime === pomMtime) {
    // 上次生成失败过：直接抛那个错，直接回退 mvn，不重跑一遍 mvn（9 秒）
    if (cached.error !== null) throw new Error(cached.error);
    return { classpath: cached.classpath, cached: true };
  }

  // 没有缓存，或 pom 变了：用 mvn 生成一份
  fs.mkdirSync(cacheDir, { recursive: true });
  const outputFile = path.join(cacheDir, `${cacheKeyOf(options.project.rootPath, options.moduleDir)}.cp`);
  /** @type {string} */
  let classpath = '';
  /** @type {string | null} */
  let failure = null;
  try {
    await compile(
      {
        cwd: path.join(options.project.rootPath, options.moduleDir),
        command: options.project.mvnPath,
        // dependency:build-classpath 是 dependency 插件的目标，和 compile 目标互不冲突
        args: [...options.project.mvnArgs, 'dependency:build-classpath', `-Dmdep.outputFile=${outputFile}`],
        javaHome: options.project.javaHome,
        timeoutMs: options.timeoutMs,
        onLine: options.onLine,
        signal: null,
      },
      { spawn: options.spawn, env: options.env },
    );
    classpath = fs.readFileSync(outputFile, 'utf8').trim();
    if (classpath === '') failure = 'mvn 生成的依赖 classpath 是空的';
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  } finally {
    fs.rmSync(outputFile, { force: true });
  }
  if (failure !== null) {
    // 失败也记下来：pom 没变就别再重跑 mvn 了，直接回退
    writeCache(cacheFile, { pomMtime, classpath: '', error: failure });
    throw new Error(failure);
  }

  writeCache(cacheFile, { pomMtime, classpath, error: null });
  return { classpath, cached: false };
};

module.exports = {
  CACHE_DIR_NAME,
  cacheKeyOf,
  readCache,
  writeCache,
  mtimeOf,
  resolveClasspathOf,
};
