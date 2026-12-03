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
 * 编译参数要与 mvn 保持一致（编码、-parameters、调试信息 -g）：生产确认框里的差异是
 * 「服务器当前版本（mvn 打的包）」与「本地编译结果」各自反编译后的逐行对比，两边编译条件不同，
 * 反编译出来的东西就不同，diff 里全是与改动无关的噪声（详见 debugArgsOf 的说明）。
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

/** Maven 编译插件的 artifactId：编码、-parameters、调试信息这些编译参数都从它的配置块里读 */
const COMPILER_PLUGIN = 'maven-compiler-plugin';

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
 * 读 pom.xml 的全文；读不到时为空串（各配置项按默认值处理）
 * @param {string} pomPath - pom.xml 的绝对路径
 * @returns {string} pom 的文本
 */
const pomTextOf = (pomPath) => {
  try {
    return fs.readFileSync(pomPath, 'utf8');
  } catch {
    return '';
  }
};

/**
 * 从 pom.xml 里读源码编码
 *
 * 编码不对时中文会变成乱码甚至编译报错，所以按 maven 的常见写法找两处：
 * <project.build.sourceEncoding> 属性与 <encoding> 配置项。
 * @param {string} pomPath - pom.xml 的绝对路径
 * @returns {string} 编码名；读不到时用默认的 UTF-8
 */
const encodingOf = (pomPath) => {
  const text = pomTextOf(pomPath);
  const property = /<project\.build\.sourceEncoding>\s*([^<\s]+)\s*<\/project\.build\.sourceEncoding>/.exec(text);
  if (property !== null) return property[1];
  const configuration = /<encoding>\s*([^<\s]+)\s*<\/encoding>/.exec(text);
  if (configuration !== null) return configuration[1];
  return DEFAULT_ENCODING;
};

/**
 * 取 pom 里某个插件配置块内的文本：从它的 <artifactId> 往前找到所在的 <plugin>，往后到 </plugin>
 *
 * 只看这个插件自己的配置块：pom 里别的插件也可能有同名的配置项（比如 <debug>），不能混进来。
 * 父 pom 里的配置读不到（这里只读本模块的 pom.xml）。
 * @param {string} pomText - pom 的文本
 * @param {string} artifactId - 插件的 artifactId
 * @returns {string} 插件配置块内的文本；pom 里没有这个插件时为空串
 */
const pluginBlockOf = (pomText, artifactId) => {
  const artifact = pomText.indexOf(`<artifactId>${artifactId}</artifactId>`);
  if (artifact < 0) return '';
  const open = pomText.lastIndexOf('<plugin>', artifact);
  const end = pomText.indexOf('</plugin>', artifact);
  if (open < 0 || end < 0) return '';
  return pomText.slice(open, end);
};

/**
 * 取文本里第一对 <tag>…</tag> 之间的值（去首尾空白）
 * @param {string} source - 文本
 * @param {string} tag - 标签名
 * @returns {string | null} 标签的值；没有这对标签时为 null
 */
const tagValueOf = (source, tag) => {
  const match = new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`).exec(source);
  return match === null ? null : match[1];
};

/**
 * 某个编译配置项的取值：先看 maven-compiler-plugin 的配置块，再看同名的属性
 *
 * maven-compiler-plugin 的每个配置项都能用属性写：<debug>…</debug> 等价于
 * <properties><maven.compiler.debug>…</maven.compiler.debug></properties>。
 * @param {string} pomText - pom 的文本
 * @param {string} tag - 配置项在插件配置块里的标签名
 * @param {string} property - 对应的属性名
 * @returns {string | null} 配置项的值；两处都没有时为 null
 */
const compilerSettingOf = (pomText, tag, property) => {
  const block = pluginBlockOf(pomText, COMPILER_PLUGIN);
  return tagValueOf(block, tag) ?? tagValueOf(pomText, property);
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
const parametersEnabledOf = (pomPath) =>
  compilerSettingOf(pomTextOf(pomPath), 'parameters', 'maven.compiler.parameters') === 'true';

/**
 * 调试信息的 javac 参数：与 maven-compiler-plugin 的 debug / debuglevel 配置保持一致
 *
 * maven-compiler-plugin 默认 debug=true，给 javac 带 -g：行号、源文件名、局部变量表都写进 class。
 * javac 自己的默认值只相当于 -g:source,lines —— 没有局部变量表。差这一点，生产确认框里的差异就没法看了：
 * 服务器上跑的是 mvn 打的包，反编译出来参数名、局部变量名都在；本地编译结果少了局部变量表，
 * 反编译出来全是 string、n、n2 这样的占位名。实测同一个 49 行的类、源码只改一行，diff 是 17 行删 17 行增，
 * 每个方法都成了一处「改动」；带上 -g 之后只剩 1 删 1 增。
 * （mvn 默认产物与 javac -g 的产物逐字节一致，所以对齐这一个参数就够了。）
 *
 * 项目在 pom 里改了这两项时跟着走：
 * - <debuglevel>…</debuglevel>：-g:<级别>，如 -g:source,lines；为 none 时不带；
 * - <debug>false</debug>：不带 -g，用 javac 的默认值。
 * @param {string} pomPath - pom.xml 的绝对路径
 * @returns {string[]} javac 的调试信息参数；空数组表示不带（用 javac 的默认值）
 */
const debugArgsOf = (pomPath) => {
  const text = pomTextOf(pomPath);
  const level = compilerSettingOf(text, 'debuglevel', 'maven.compiler.debuglevel');
  if (level !== null) return level === 'none' ? [] : [`-g:${level}`];
  return compilerSettingOf(text, 'debug', 'maven.compiler.debug') === 'false' ? [] : ['-g'];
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
      // 调试信息与 mvn 一致（默认 -g）：少了局部变量表，生产确认框里的差异全是参数名的噪声
      ...debugArgsOf(pomPath),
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
  COMPILER_PLUGIN,
  sourceVersionOf,
  javaMajorOfHome,
  javacPathOf,
  encodingOf,
  parametersEnabledOf,
  debugArgsOf,
  outputDirOf,
  javacCommandOf,
  cleanOutputDir,
};
