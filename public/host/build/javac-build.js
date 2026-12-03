/**
 * @file javac 精确编译（CommonJS，preload 侧）：只编译要热更新的那几个 .java
 *
 * 为什么不用 mvn：mvn compile 是模块级的 —— 一个模块几千个源文件，即便 target/classes
 * 还在、maven 只做增量（只重编过期的源），它也要重新扫描全部源文件、解析插件与依赖，
 * 实测 link-base 模块（2275 个源文件）增量也要 35 秒。
 * 而热更新通常只改了一两个文件：javac 直接编译这几个文件，产出同样完整
 * （主 class + 内部类一起出），实测 2.6 秒。
 *
 * 前提与边界（都已在 pipeline.js 里兜住）：
 * - 需要模块的依赖 classpath：由 build-classpath 一次性生成并缓存（见 classpath-cache.js）；
 * - 同模块其它已改动的文件不会被一并编译 —— 热更新的语义本来就是「只替换我改的那个类」；
 * - javac 编译不了（依赖缺失、classpath 拿不到等）时回退到 mvn 编译，不影响可用性。
 *
 * 复用的进程管理在 local-build.js 的 compile（spawn + 超时 + 中止 + 逐行日志），
 * 那里与 mvn 无关，只是「跑一条命令并把输出推给界面」。
 */

const fs = require('fs');
const path = require('path');

/** 源码编码没在 pom 里声明时用这个：绝大多数项目都是 UTF-8 */
const DEFAULT_ENCODING = 'UTF-8';

/** 编译产物目录名（放在模块的 target 下，与 mvn 的 target/classes 分开，互不干扰） */
const OUTPUT_DIR_NAME = 'hot-reload-classes';

/**
 * 项目用的 JDK 主版本号 → javac 的 -source/-target 取值
 *
 * JDK 8 用 "1.8"（8 之后 javac 接受不带 1. 的写法，但 "1.8" 两边都认）；
 * 9 及以上用主版本号本身。
 * @param {number | null} major - JDK 主版本号；取不到时为 null
 * @returns {string} -source/-target 的取值
 */
const sourceVersionOf = (major) => (major === null ? '1.8' : major === 8 ? '1.8' : String(major));

/**
 * 从 JDK 目录里读主版本号
 *
 * <javaHome>/release 里有 JAVA_VERSION="1.8.0_332"（8）或 "17.0.1"（9+）。
 * preload 侧是 CommonJS，用不了 src/core/java-version.ts 那个 TypeScript 版本，这里自己读一份。
 * @param {string} javaHome - JDK 目录
 * @returns {number | null} 主版本号；读不到时为 null
 */
const javaMajorOfHome = (javaHome) => {
  /** @type {string} */
  let text = '';
  try {
    text = fs.readFileSync(path.join(javaHome, 'release'), 'utf8');
  } catch {
    return null;
  }
  const match = /JAVA_VERSION="?(\d+)(?:\.(\d+))?/.exec(text);
  if (match === null) return null;
  const major = Number(match[1]);
  // 1.8.0_332 这种写法：主版本是 1，次版本才是真正的 Java 版本
  if (major === 1) return match[2] === undefined ? null : Number(match[2]);
  return major;
};

/**
 * javac 可执行文件的路径：<javaHome>/bin/javac
 * @param {{javaHome: string}} project - 项目配置
 * @returns {string} javac 的绝对路径
 */
const javacPathOf = (project) => path.join(project.javaHome, 'bin', 'javac');

/**
 * 从 pom.xml 里读源码编码
 *
 * 编码不对时中文会变成乱码甚至编译报错，所以按 maven 的常见写法找两处：
 * <project.build.sourceEncoding> 属性与 <encoding> 配置项。
 * @param {string} pomPath - pom.xml 的绝对路径
 * @returns {string} 编码名；读不到时用默认的 UTF-8
 */
const encodingOf = (pomPath) => {
  /** @type {string} */
  let text = '';
  try {
    text = fs.readFileSync(pomPath, 'utf8');
  } catch {
    return DEFAULT_ENCODING;
  }
  const property = /<project\.build\.sourceEncoding>\s*([^<\s]+)\s*<\/project\.build\.sourceEncoding>/.exec(text);
  if (property !== null) return property[1];
  const configuration = /<encoding>\s*([^<\s]+)\s*<\/encoding>/.exec(text);
  if (configuration !== null) return configuration[1];
  return DEFAULT_ENCODING;
};

/**
 * pom 里有没有开 <parameters>true</parameters>
 *
 * maven-compiler-plugin 的这个开关会把方法参数名写进 class 文件，
 * Spring 的 @Value("${xxx}") 按参数名注入，少了它注入就拿不到值。
 * javac 要手动带上 -parameters，否则编出来的 class 与 mvn 编的不一样。
 * @param {string} pomPath - pom.xml 的绝对路径
 * @returns {boolean} 是否要带 -parameters
 */
const parametersEnabledOf = (pomPath) => {
  /** @type {string} */
  let text = '';
  try {
    text = fs.readFileSync(pomPath, 'utf8');
  } catch {
    return false;
  }
  return /<parameters>\s*true\s*<\/parameters>/.test(text);
};

/**
 * javac 的输出目录：<模块>/target/hot-reload-classes
 *
 * 与 mvn 的 target/classes 分开：javac 编译失败时不会把 mvn 的产物搅乱，
 * 收集产物时也只需看这一个目录（里面不会有上次编译的残留）。
 * @param {string} rootPath - 工程根目录
 * @param {string} moduleDir - 模块目录（相对工程根目录）
 * @returns {string} 输出目录的绝对路径
 */
const outputDirOf = (rootPath, moduleDir) =>
  path.join(rootPath, moduleDir, 'target', OUTPUT_DIR_NAME);

/**
 * 拼出 javac 的命令与参数
 *
 * -cp 里除了依赖 jar，还带上模块自己的 target/classes：同模块其它类从那里取，
 * javac 就不用去 sourcepath 里重新找源文件（少一堆隐式编译）。
 * -sourcepath 仍然给上：target/classes 里没有的类（比如刚加的）能从源文件找到。
 * @param {object} options - 参数
 * @param {{javaHome: string, rootPath: string}} options.project - 项目配置
 * @param {string} options.moduleDir - 模块目录（相对工程根目录）
 * @param {string[]} options.javaFiles - 要编译的 .java 绝对路径
 * @param {string} options.classpath - 依赖 classpath
 * @param {number | null} options.javaMajor - 编译用 JDK 的主版本号
 * @returns {{command: string, args: string[], outputDir: string}} 命令、参数与输出目录
 */
const javacCommandOf = (options) => {
  const moduleRoot = path.join(options.project.rootPath, options.moduleDir);
  const outputDir = outputDirOf(options.project.rootPath, options.moduleDir);
  const classesDir = path.join(moduleRoot, 'target', 'classes');
  const sourcePath = path.join(moduleRoot, 'src', 'main', 'java');
  const version = sourceVersionOf(options.javaMajor);
  // 模块自己的 target/classes 放在依赖之后：依赖 jar 优先，与 mvn 的 classpath 顺序一致
  const classpath = options.classpath === '' ? classesDir : `${options.classpath}${path.delimiter}${classesDir}`;
  const pomPath = path.join(moduleRoot, 'pom.xml');
  return {
    command: javacPathOf(options.project),
    args: [
      '-encoding',
      encodingOf(pomPath),
      '-source',
      version,
      '-target',
      version,
      '-nowarn',
      // pom 里开了 <parameters>true</parameters> 时必须带上，否则 class 里没有参数名
      ...(parametersEnabledOf(pomPath) ? ['-parameters'] : []),
      '-cp',
      classpath,
      '-sourcepath',
      sourcePath,
      '-d',
      outputDir,
      ...options.javaFiles,
    ],
    outputDir,
  };
};

/**
 * 清空输出目录：上一次编译留下的 class 不能混进这一次的产物
 * @param {string} outputDir - 输出目录
 * @returns {void}
 */
const cleanOutputDir = (outputDir) => {
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
};

module.exports = {
  DEFAULT_ENCODING,
  OUTPUT_DIR_NAME,
  sourceVersionOf,
  javaMajorOfHome,
  javacPathOf,
  encodingOf,
  parametersEnabledOf,
  outputDirOf,
  javacCommandOf,
  cleanOutputDir,
};
