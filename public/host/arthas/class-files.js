/**
 * @file 编译产物的收集与 class 主版本号（CommonJS，preload 侧）
 *
 * 两件事：
 * 1. 收集产物：target/classes 下的主 class 与它的内部类（X.class、X$1.class…）成组替换；
 *    一次热更多个文件时按类逐个收集，每个产物带上它属于哪个类；
 * 2. 读 class 文件头的主版本号，与目标 JVM 的主版本号比对——
 *    高版本 class 推给 Java 8 节点会失败，必须在上传与替换之前拦住。
 *
 * 「哪些文件名算这个类的产物」「产物在上传目录里放哪」是纯函数（classFileNamesOf、remoteRelativePathOf），
 * 落盘读写是薄薄一层包装。
 */

const fs = require('fs');
const path = require('path');

/**
 * 一个 class 文件（落盘读写层只认这三样）
 * @typedef {object} ClassFileCore
 * @property {string} name 文件名（X.class / X$1.class）
 * @property {string} path 本地绝对路径
 * @property {number} size 字节数
 */

/**
 * 编译产物（结构见 src/types/run.ts 的 ClassFileInfo）：
 * 在 ClassFileCore 之上多一个 className —— 这个 class 属于哪个类（一次热更多个文件时，一批产物来自多个类）
 * @typedef {ClassFileCore & {className: string}} CollectedClassFile
 */

/** class 文件的魔数 CAFEBABE */
const CLASS_MAGIC = Buffer.from([0xca, 0xfe, 0xba, 0xbe]);

/** class 文件头里主版本号的偏移：前 4 字节魔数、2 字节次版本号、接着 2 字节主版本号 */
const MAJOR_VERSION_OFFSET = 6;

/**
 * Java 5 起：class 主版本号 = Java 主版本号 + 44（Java 8 → 52、Java 11 → 55、Java 17 → 61）。
 * 渲染层传进来的 targetJavaMajorVersion 是 Java 主版本号（8），class 文件头里是 52，
 * 两边要换算到同一个口径才能比。
 */
const CLASS_MAJOR_OFFSET = 44;

/**
 * 类全名里的类简名（最后一个小数点之后、内部类的 $ 之前）
 * @param {string} className - 类全名，如 com.example.demo.SaleOrderService
 * @returns {string} 类简名，如 SaleOrderService
 */
const simpleNameOf = (className) => {
  const last = className.split('.').pop();
  return last === undefined ? className : last.split('$')[0];
};

/**
 * 类全名对应的包路径（'com/example/demo'）
 * @param {string} className - 类全名
 * @returns {string} 包路径；默认包时返回空串
 */
const packagePathOf = (className) => className.split('.').slice(0, -1).join('/');

/**
 * 模块的编译产物目录
 * @param {string} rootPath - 工程根目录
 * @param {string} moduleDir - 模块目录（相对工程根目录）
 * @returns {string} target/classes 的绝对路径
 */
const classesDirOf = (rootPath, moduleDir) => path.join(rootPath, moduleDir, 'target', 'classes');

/**
 * 收集编译产物的结果
 * @typedef {object} CollectedArtifacts
 * @property {ClassFileCore[]} files 这一轮编译出来的产物（主 class 在前，内部类按名字排）
 * @property {string[]} staleNames 被当成上次编译残留而排除的文件名
 */

/** 同一批编译出来的 class 文件，修改时间相差不会超过这个数（毫秒） */
const SAME_BATCH_GAP_MS = 2000;

/**
 * 从一批文件名里挑出属于该类的 class 文件（主 class 在前，内部类按名字排）
 * 只认 X.class 与 X$*.class：同前缀的 Xy.class 是另一个类，不能一起替换。
 * @param {string[]} fileNames - 目录里的文件名
 * @param {string} simpleName - 类简名
 * @returns {string[]} 属于该类的 class 文件名
 */
const classFileNamesOf = (fileNames, simpleName) => {
  const mainName = `${simpleName}.class`;
  const innerNames = fileNames
    .filter((name) => name.startsWith(`${simpleName}$`) && name.endsWith('.class'))
    .sort();
  return fileNames.includes(mainName) ? [mainName, ...innerNames] : innerNames;
};

/**
 * 带修改时间的 class 文件（名字之外的字段由调用方决定，原样保留）
 * @template T
 * @typedef {{name: string, mtimeMs: number} & T} TimedClassFile
 */

/**
 * 把该类的 class 文件分成「这一轮编译出来的」与「上次编译残留的」。
 *
 * mvn compile 不会删掉上一次留下的内部类：源码里删掉一个内部类后，X$2.class 还留在 target/classes 里，
 * 只按文件名收集就会把它当成产物一起上传、一起 retransform 进目标 JVM。
 * 以主 class 的修改时间为基准，比它早得多的文件不是这一轮编译出来的。
 *
 * 这是按修改时间推断的：同一批编译出来的文件时间只差毫秒级，所以这一轮的产物不会被误排除；
 * 上一次编译恰好发生在这一轮之前的 SAME_BATCH_GAP_MS 之内、并且其间删过内部类时，
 * 残留文件会被当成产物（极端情况，与不做区分时一样）。
 * @template T
 * @param {TimedClassFile<T>[]} files - 该类的 class 文件（带修改时间）
 * @returns {{kept: TimedClassFile<T>[], stale: TimedClassFile<T>[]}} 这一轮的文件与残留的文件
 */
const splitStaleClassFiles = (files) => {
  const main = files.find((file) => !file.name.includes('$'));
  if (main === undefined) return { kept: [...files], stale: [] };
  const cutoff = main.mtimeMs - SAME_BATCH_GAP_MS;
  return {
    kept: files.filter((file) => file.mtimeMs >= cutoff),
    stale: files.filter((file) => file.mtimeMs < cutoff),
  };
};

/**
 * 收集编译产物（主 class + 内部类），排除上次编译残留的内部类
 * @param {string} classesDir - target/classes 下的包目录
 * @param {string} simpleName - 类简名
 * @returns {Promise<CollectedArtifacts>} 产物与被排除的残留；主 class 不存在时产物里没有它
 */
const collectClassFiles = async (classesDir, simpleName) => {
  const entries = await fs.promises.readdir(classesDir, { withFileTypes: true });
  const names = classFileNamesOf(
    entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
    simpleName,
  );
  /** @type {{name: string, mtimeMs: number, size: number}[]} */
  const timed = [];
  for (const name of names) {
    const stat = await fs.promises.stat(path.join(classesDir, name));
    timed.push({ name, mtimeMs: stat.mtimeMs, size: stat.size });
  }
  const split = splitStaleClassFiles(timed);
  const files = split.kept.map(
    (item) => ({ name: item.name, path: path.join(classesDir, item.name), size: item.size }),
  );
  return { files, staleNames: split.stale.map((item) => item.name) };
};

/**
 * 从 class 文件的字节里读主版本号
 * @param {Buffer} buffer - class 文件内容（至少 8 字节）
 * @returns {number} 主版本号（Java 8 的 class 是 52）
 * @throws {Error} 内容太短或魔数不对（不是 class 文件）
 */
const majorVersionOf = (buffer) => {
  if (buffer.length < MAJOR_VERSION_OFFSET + 2) {
    throw new Error('class 文件太短，读不出主版本号');
  }
  if (!buffer.subarray(0, 4).equals(CLASS_MAGIC)) {
    throw new Error('不是 class 文件（魔数不对）');
  }
  return buffer.readUInt16BE(MAJOR_VERSION_OFFSET);
};

/**
 * 读 class 文件的主版本号
 * @param {string} classFilePath - class 文件路径
 * @returns {Promise<number>} 主版本号
 */
const readMajorVersion = async (classFilePath) => majorVersionOf(await fs.promises.readFile(classFilePath));

/**
 * 目标 JVM 的主版本号对应的 class 主版本号上限
 * @param {number} javaMajorVersion - Java 主版本号（如 8）
 * @returns {number} class 主版本号上限（如 52）
 */
const maxClassMajorOf = (javaMajorVersion) => javaMajorVersion + CLASS_MAJOR_OFFSET;

/**
 * class 主版本号是否高于目标 JVM（高版本 class 推给老 JVM 会失败）
 * @param {number} classMajorVersion - class 文件的主版本号（如 52）
 * @param {number | null} targetJavaMajorVersion - 目标 JVM 的 Java 主版本号；null 表示没探测过，跳过校验
 * @returns {boolean} 高于目标时返回 true
 */
const isClassTooNew = (classMajorVersion, targetJavaMajorVersion) => {
  if (targetJavaMajorVersion === null) return false;
  return classMajorVersion > maxClassMajorOf(targetJavaMajorVersion);
};

/** 去掉重复的类名（保持首次出现的顺序）：同一个类被列两次就会收集两遍、上传两遍同名的文件 */
const uniqueClassNames = (/** @type {string[]} */ classNames) => [...new Set(classNames)];

/**
 * 一个 class 在上传目录里的相对路径：按包路径分子目录，如 com/x/A.class
 * 不能全部平铺在上传目录里：不同包下的同名类（com.a.User 与 com.b.User）都是 User.class，平铺就会互相覆盖。
 * retransform、dump、独立反编译都只看文件内容，不看文件名，按包路径放对它们没有影响。
 * @param {string} className - 类全名
 * @param {string} fileName - class 文件名（X.class / X$1.class）
 * @returns {string} 相对于上传目录的路径
 */
const remoteRelativePathOf = (className, fileName) => {
  const packagePath = packagePathOf(className);
  return packagePath === '' ? fileName : `${packagePath}/${fileName}`;
};

/**
 * 收集一个类的产物并校验主版本号（实施约定 §3.1 第 3 步）
 * 主 class 必须存在；主版本号高于目标 JVM 时直接报错——class 是这一步刚编译出来的，
 * 渲染层在此之前拿不到它，「先拦截再替换」只能落在这里。
 * @param {string} baseDir - class 文件所在根目录（模块的 target/classes 或 javac 的输出目录）
 * @param {string} className - 类全名
 * @param {number | null} targetJavaMajorVersion - 目标 JVM 的 Java 主版本号；null 表示没探测过，跳过校验
 * @returns {Promise<{files: CollectedClassFile[], majorVersion: number, staleNames: string[]}>}
 *   这个类的产物（每个带 className）、主 class 的主版本号、残留的文件名
 * @throws {Error} 找不到编译产物，或 class 主版本号高于目标 JVM
 */
const collectOneClass = async (baseDir, className, targetJavaMajorVersion) => {
  const simpleName = simpleNameOf(className);
  const packageDir = path.join(baseDir, packagePathOf(className));
  /** @type {ClassFileCore[]} */
  let files = [];
  /** @type {string[]} */
  let staleNames = [];
  try {
    const collected = await collectClassFiles(packageDir, simpleName);
    files = collected.files;
    staleNames = collected.staleNames;
  } catch (err) {
    throw new Error(`未找到编译产物：${packageDir}`);
  }
  const mainClassName = `${simpleName}.class`;
  const mainFile = files.find((file) => file.name === mainClassName);
  if (mainFile === undefined) throw new Error(`未找到编译产物：${mainClassName}`);
  const majorVersion = await readMajorVersion(mainFile.path);
  // 高版本 class 推给 Java 8 节点会失败，必须在上传与替换之前拦住
  if (isClassTooNew(majorVersion, targetJavaMajorVersion)) {
    throw new Error(
      `类 ${className} 的 class 主版本号 ${majorVersion} 高于目标 JVM（Java ${targetJavaMajorVersion}），请用对应版本的 JDK 编译`,
    );
  }
  return {
    files: files.map((file) => ({ ...file, className })),
    majorVersion,
    staleNames,
  };
};

/**
 * 一次编译得到的产物信息
 * @typedef {object} CompileArtifacts
 * @property {CollectedClassFile[]} files 这一轮编译出来的产物（每个带所属的类）
 * @property {number} majorVersion 全部产物里最高的 class 主版本号
 * @property {string[]} staleNames 被当成上次编译残留而排除的文件名
 */

/**
 * 收集一次编译的产物并校验主版本号：按类逐个收集，哪个类出了问题就在报错里点名
 * @param {string} rootPath - 工程根目录
 * @param {string} moduleDir - 模块目录（相对工程根目录）
 * @param {string[]} classNames - 要热更的类全名（一次热更多个文件时有多个）
 * @param {number | null} targetJavaMajorVersion - 目标 JVM 的 Java 主版本号；null 表示没探测过，跳过校验
 * @param {string} [classesDir] - class 文件所在根目录；不给就用模块的 target/classes
 *   （javac 精确编译的产物在 target/hot-reload-classes 下，这时要传进来）
 * @returns {Promise<CompileArtifacts>} 产物信息
 * @throws {Error} 没有指定类、找不到编译产物，或 class 主版本号高于目标 JVM
 */
const collectArtifactsOf = async (rootPath, moduleDir, classNames, targetJavaMajorVersion, classesDir) => {
  const names = uniqueClassNames(classNames);
  if (names.length === 0) throw new Error('没有指定要热更新的类');
  const baseDir = classesDir === undefined ? classesDirOf(rootPath, moduleDir) : classesDir;
  // 按类逐个收集；哪个类出了问题（找不到产物、主版本号过高）就在它自己的报错里点名
  const collected = [];
  for (const className of names) collected.push(await collectOneClass(baseDir, className, targetJavaMajorVersion));
  return {
    files: collected.flatMap((item) => item.files),
    majorVersion: Math.max(...collected.map((item) => item.majorVersion)),
    staleNames: collected.flatMap((item) => item.staleNames),
  };
};

module.exports = {
  CLASS_MAGIC,
  CLASS_MAJOR_OFFSET,
  simpleNameOf,
  packagePathOf,
  classesDirOf,
  classFileNamesOf,
  splitStaleClassFiles,
  collectClassFiles,
  uniqueClassNames,
  remoteRelativePathOf,
  collectArtifactsOf,
  majorVersionOf,
  readMajorVersion,
  maxClassMajorOf,
  isClassTooNew,
};
