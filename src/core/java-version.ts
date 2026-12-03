/**
 * @file Java 版本号的解析与比对（纯函数）：目标 JVM 主版本号、class 主版本号、JDK 主目录
 *
 * 用途有三处：
 * 1. 从探测结果里的 javaVersion 解析出目标 JVM 的主版本号（传给 prepare 做 class 版本校验）；
 * 2. 从 class 主版本号反推对应的 Java 版本（class 主版本号比 Java 版本号大 44）；
 * 3. 从项目的 JAVA_HOME 路径猜出编译用的 JDK 版本，用来在编译之前就拦下
 *    「用高版本 JDK 编译、推给低版本 JVM」这种必然失败的组合。
 */

/** class 文件头的主版本号比 Java 版本号大 44（Java 5 起一直如此）：52 → Java 8，61 → Java 17 */
const CLASS_MAJOR_OFFSET = 44;

/** 最早有意义的 class 主版本号：45 对应 Java 1.1 */
const MIN_CLASS_MAJOR = 45;

/** JDK 主目录里的旧式版本号：jdk1.8.0_332 */
const JDK_LEGACY = /jdk1\.(\d+)/i;

/** JDK 主目录里的带名版本号：zulu-8、jdk-17.0.1、temurin-17 */
const JDK_NAMED = /(?:openjdk|jdk|java|zulu|temurin|corretto|graalvm)[-_]?(\d+)(?:\.(\d+))?/i;

/** JDK 主目录里的纯版本号目录：/17.0.1.jdk/ */
const JDK_VERSION_DIR = /\/(\d+)(?:\.\d+)*\.jdk/i;

/**
 * 从一段文本里取出版本号：优先取引号里的那一段（java -version 的输出是 java version "1.8.0_332"）
 * @param text - 原始文本
 * @returns 版本号文本
 */
const versionTextOf = (text: string): string => {
  const quoted = /"([^"]+)"/.exec(text);
  return quoted === null ? text : quoted[1];
};

/**
 * 把 java -version 的输出解析成主版本号
 *
 * 1.8.0_332 → 8（1.x 的次版本号才是真正的 Java 版本），11.0.2 → 11，17 → 17。
 * @param javaVersion - 版本文本（可带引号与前缀）；null 表示取不到
 * @returns 主版本号；解析不出来时为 null
 */
export const parseJavaMajorVersion = (javaVersion: string | null): number | null => {
  if (javaVersion === null) return null;
  const text = versionTextOf(javaVersion.trim());
  if (text === '') return null;
  const matched = /^(\d+)(?:\.(\d+))?/.exec(text);
  if (matched === null) return null;
  const major = Number(matched[1]);
  const minor = matched[2] === undefined ? undefined : Number(matched[2]);
  // 1.x 是旧式版本号：1.8 表示 Java 8，次版本号才是真正的版本
  if (major === 1) return minor === undefined ? null : minor;
  return major;
};

/**
 * class 文件头的主版本号 → 对应的 Java 版本号
 * @param classMajor - class 主版本号
 * @returns Java 版本号；主版本号早于 Java 1.1 时为 null
 */
export const javaVersionOfClassMajor = (classMajor: number): number | null =>
  Number.isInteger(classMajor) && classMajor >= MIN_CLASS_MAJOR
    ? classMajor - CLASS_MAJOR_OFFSET
    : null;

/**
 * 从 JDK 主目录路径里读出 Java 主版本号
 *
 * 只认几种常见写法，认不出来就返回 null（不猜就不拦）：jdk1.8.0_332、zulu-8、jdk-17.0.1、
 * temurin-17、/17.0.1.jdk/。
 * @param javaHome - JAVA_HOME 路径
 * @returns 主版本号；认不出来时为 null
 */
export const javaMajorOfJdkHome = (javaHome: string): number | null => {
  const text = javaHome.trim();
  if (text === '') return null;
  const legacy = JDK_LEGACY.exec(text);
  if (legacy !== null) return Number(legacy[1]);
  const named = JDK_NAMED.exec(text);
  if (named !== null) {
    const major = Number(named[1]);
    const minor = named[2] === undefined ? undefined : Number(named[2]);
    return major === 1 ? (minor ?? null) : major;
  }
  const versionDir = JDK_VERSION_DIR.exec(text);
  if (versionDir !== null) return Number(versionDir[1]);
  return null;
};

/**
 * class 主版本号对应的 Java 版本是否高于目标 JVM
 * @param classMajor - class 主版本号
 * @param targetJavaMajor - 目标 JVM 的主版本号
 * @returns 是否高于目标 JVM（class 主版本号过小、认不出来时按不高于处理）
 */
export const isClassAboveTarget = (classMajor: number, targetJavaMajor: number): boolean => {
  const version = javaVersionOfClassMajor(classMajor);
  return version !== null && version > targetJavaMajor;
};
