/**
 * @file 项目卡片摘要的纯函数：路径缩略与 JDK 名提取
 *
 * 卡片上只显示一行摘要，长路径要缩略、完整的路径放在 title 里；
 * JAVA_HOME 是一长串目录，界面上显示 JDK 名（zulu-8）更省地方。
 */

/**
 * 缩略路径：只保留末尾几段，前面用 … 代替
 *
 * 分隔符两种都认：Windows 的工程根目录（校验允许 C:\ 开头）也要能缩。
 * @param path - 完整路径
 * @param keepSegments - 保留末尾几段
 * @returns 缩略后的路径；路径本来就短时原样返回
 */
export const shortenPath = (path: string, keepSegments: number): string => {
  const trimmed = path.trim();
  if (trimmed === '') return '';
  const segments = trimmed.split(/[\\/]/).filter((item) => item !== '');
  if (segments.length <= keepSegments) return trimmed;
  return `…/${segments.slice(segments.length - keepSegments).join('/')}`;
};

/** JAVA_HOME 里没有信息量的目录名：JDK 真正的名字在它们的上面一层 */
const JAVA_HOME_NOISE = new Set(['home', 'contents', 'bin', 'lib', 'jre']);

/** 看着像 JDK 的目录名：zulu / openjdk / temurin / corretto / graalvm … */
const JDK_FAMILY = /^(jdk|jre|java|openjdk|zulu|temurin|corretto|graalvm|graal)/i;

/**
 * JAVA_HOME 的显示名：从路径尾部往上找第一个有意义的目录名
 *
 * macOS 常见布局 …/JavaVirtualMachines/zulu-8.jdk/Contents/Home → zulu-8；
 * Linux 常见布局 /usr/lib/jvm/java-8-openjdk → java-8-openjdk。
 * 找不到带版本号或像 JDK 名的目录时（如 /usr/lib/jvm），宁可显示完整路径，
 * 也不显示 'jvm' 这种看不出是哪套 JDK 的名字。
 * @param javaHome - JAVA_HOME 路径
 * @returns 显示用的名字；路径为空时返回空串
 */
export const javaHomeLabel = (javaHome: string): string => {
  const trimmed = javaHome.trim();
  if (trimmed === '') return '';
  const segments = trimmed.split(/[\\/]/).filter((item) => item !== '');
  const meaningful = segments.filter((segment) => !JAVA_HOME_NOISE.has(segment.toLowerCase()));
  // 先找带版本号的（zulu-8.jdk、java-8-openjdk、jdk-17），再找像 JDK 家族名的
  const versioned = meaningful.find((segment) => /\d/.test(segment));
  const family = meaningful.find((segment) => JDK_FAMILY.test(segment));
  const picked = versioned ?? family;
  if (picked !== undefined) return picked.replace(/\.jdk$/i, '');
  // 认不出来：给完整路径，别给一个看不出所以然的名字
  return trimmed;
};
