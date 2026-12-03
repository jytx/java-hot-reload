/**
 * @file 模块的编译（CommonJS，preload 侧）：按项目的编译方式，用 javac 精确编译选中的文件，或用 mvn 编译整个模块
 *
 * 从 pipeline.js 拆出：链路只关心「编译完的产物在哪个目录」，编译方式的选择与回退放在这里。
 * javac 命令的拼装在 javac-build.js，依赖 classpath 的生成与缓存在 classpath-cache.js。
 */

const { spawn } = require('child_process');
const { emitLog } = require('../event-bridge.js');
const { compile, compileTargetOf, COMPILE_TIMEOUT_MS, CANCELLED_MESSAGE } = require('./local-build.js');
const javacBuild = require('./javac-build.js');
const classpathCache = require('./classpath-cache.js');
const { PLUGIN_DATA_DIR } = require('../local-files.js');

/**
 * classpath 缓存放在哪：默认插件数据目录，单测换成临时目录（不碰真实数据）
 * @type {() => string}
 */
let classpathCacheDirProvider = () => PLUGIN_DATA_DIR;

/**
 * 更换 classpath 缓存目录的提供者（给单测用）
 * @param {() => string} provider - 新的提供者
 * @returns {void}
 */
const setClasspathCacheDirProvider = (provider) => {
  classpathCacheDirProvider = provider;
};

/**
 * 准备请求里编译用得到的字段（结构见 src/types/run.ts 的 PrepareRequest）
 * @typedef {object} CompileRequestLike
 * @property {import('./local-build.js').ProjectLike} project
 * @property {{moduleDir: string}} module
 * @property {string[]} javaFiles
 */

/**
 * 批次登记里编译用得到的字段
 * @typedef {object} CompileRecordLike
 * @property {AbortController} controller 编译期间的中止信号
 */

/**
 * 把进程输出逐行推给界面
 * @param {string} buildId - 批次号
 * @returns {(line: string) => void} 收到一行输出时的回调
 */
const logLineTo = (buildId) => (line) => emitLog(buildId, 'info', line);

/**
 * 用 mvn 编译整个模块：<rootPath>/<moduleDir> 下跑 mvn compile，输出逐行推给调用方
 * @param {string} buildId - 批次号
 * @param {CompileRequestLike} req - 准备请求
 * @param {CompileRecordLike} record - 批次登记
 * @returns {Promise<void>} 编译结束后落定
 */
const mavenCompile = async (buildId, req, record) => {
  const target = compileTargetOf(req.project, req.module.moduleDir);
  // 目标由这里给全：local-build 的 compile() 不统一补 'compile'
  const args = [...target.args, 'compile'];
  // 先推一条，渲染层据此知道这一次的批次号
  emitLog(buildId, 'info', `编译 ${req.module.moduleDir}：${target.command} ${args.join(' ')}`);
  await compile(
    {
      cwd: target.cwd,
      command: target.command,
      args,
      javaHome: req.project.javaHome,
      timeoutMs: COMPILE_TIMEOUT_MS,
      onLine: logLineTo(buildId),
      signal: record.controller.signal,
    },
    { spawn, env: process.env },
  );
  emitLog(buildId, 'ok', `编译 ${req.module.moduleDir}：完成`);
};

/**
 * 用 javac 精确编译要热更新的那几个 .java
 *
 * mvn compile 是模块级的：几千个源文件的模块，即便只做增量也要重新扫描全部源文件，
 * 实测 35 秒起步；而热更新通常只改了一两个文件，javac 直接编译它们只要几秒。
 *
 * 依赖 classpath 由 mvn dependency:build-classpath 一次性生成并缓存（见 classpath-cache.js）。
 * @param {string} buildId - 批次号
 * @param {CompileRequestLike} req - 准备请求
 * @param {CompileRecordLike} record - 批次登记
 * @returns {Promise<string>} 产物所在目录（模块的 target/hot-reload-classes）
 */
const fastCompile = async (buildId, req, record) => {
  const moduleDir = req.module.moduleDir;
  const resolved = await classpathCache.resolveClasspathOf({
    project: req.project,
    moduleDir,
    dataDir: classpathCacheDirProvider(),
    onLine: logLineTo(buildId),
    spawn,
    env: process.env,
    timeoutMs: COMPILE_TIMEOUT_MS,
  });
  const command = javacBuild.javacCommandOf({
    project: req.project,
    moduleDir,
    javaFiles: req.javaFiles,
    classpath: resolved.classpath,
    javaMajor: javacBuild.javaMajorOfHome(req.project.javaHome),
  });
  javacBuild.cleanOutputDir(command.outputDir);
  const files = req.javaFiles.length === 1 ? req.javaFiles[0] : `${req.javaFiles.length} 个文件：${req.javaFiles.join('、')}`;
  emitLog(buildId, 'info', `精确编译 ${files}（依赖 classpath ${resolved.cached ? '用缓存' : '已生成'}）：${command.command}`);
  await compile(
    {
      cwd: command.outputDir,
      command: command.command,
      args: command.args,
      javaHome: req.project.javaHome,
      timeoutMs: COMPILE_TIMEOUT_MS,
      onLine: logLineTo(buildId),
      signal: record.controller.signal,
    },
    { spawn, env: process.env },
  );
  emitLog(buildId, 'ok', `精确编译 ${files}：完成`);
  return command.outputDir;
};

/**
 * 编译：优先 javac 精确编译，编译不了（缺依赖、classpath 拿不到等）就回退 mvn 编译整个模块
 *
 * 回退是兜底，不是常态：javac 编译不了时说明这个项目离不开 maven 的那套编译配置，
 * 那就老老实实编译整个模块，慢一点但结果与以前一样。
 * @param {string} buildId - 批次号
 * @param {CompileRequestLike} req - 准备请求（project.compileMode 决定编译方式）
 * @param {CompileRecordLike} record - 批次登记
 * @returns {Promise<string | null>} 产物所在目录；null 表示用 mvn 的 target/classes
 */
const compileModule = async (buildId, req, record) => {
  if (req.project.compileMode !== 'maven') {
    try {
      return await fastCompile(buildId, req, record);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // 中止不是「编译不了」：直接往外抛，不回退（回退了会接着编译，用户点了中止却还在编译）
      if (message === CANCELLED_MESSAGE) throw err;
      emitLog(buildId, 'warn', `javac 精确编译失败（${message}），改用 mvn 编译整个模块`);
    }
  }
  await mavenCompile(buildId, req, record);
  return null;
};

module.exports = { setClasspathCacheDirProvider, mavenCompile, fastCompile, compileModule };
