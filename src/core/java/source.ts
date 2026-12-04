/**
 * @file Java 源文件内容的解析（纯函数）：从 .java 文本里读出包名与顶层类型
 *
 * 与同目录的 path.ts 分工：
 * - path.ts 看的是**路径**：文件属于哪个工程、哪个模块，按目录结构推出类全名；
 * - source.ts 看的是**内容**：按源码里的 package 声明与类型声明推出类全名。
 *
 * 内容优先于路径：源码里的 package 才是 javac 算产物路径的依据（产物落在
 * target/classes/<源码里的包路径>/<类名>.class），所以源码与目录不一致时以源码为准。
 *
 * 只做「认包名与类型名」这件事，不做完整的语法分析：注释里的内容一律跳过，
 * 类体里的类型（内部类）不算顶层类型。全是纯函数：不读磁盘、不碰全局状态。
 */

/** 从源文件内容里读出来的顶层类型 */
export interface JavaSourceType {
  /** 类型名（不含包名） */
  readonly name: string;
  /** 是不是 public 的 */
  readonly isPublic: boolean;
}

/** 从源文件内容里读出来的包名与顶层类型 */
export interface JavaSourceInfo {
  /** package 声明里的包名；没有 package 声明时为空串 */
  readonly packageName: string;
  /** 顶层类型（class / interface / enum / record / 注解类型），按出现顺序 */
  readonly types: readonly JavaSourceType[];
}

/** package 声明：行首（可有缩进）package 后面跟包名，结尾是分号 */
const PACKAGE_PATTERN = /^\s*package\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*;/;

/** 顶层类型声明：行首的修饰符 + 类型关键字 + 名字 */
const TYPE_PATTERN =
  /^(?:(?:public|protected|private|static|final|abstract|strictfp|sealed|non-sealed)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/;

/** 注解类型声明：@interface 与普通类型一样按「类型名」处理 */
const ANNOTATION_TYPE_PATTERN =
  /^(?:(?:public|protected|private|static|final|abstract|strictfp|sealed|non-sealed)\s+)*@interface\s+([A-Za-z_$][\w$]*)/;

/** 一行去掉注释后的代码，以及它开始时所在的花括号深度 */
interface CodeLine {
  /** 去掉注释后的代码 */
  readonly code: string;
  /** 这一行开始时所在的花括号深度：0 表示在类体之外 */
  readonly depth: number;
}

/**
 * 去掉注释后的代码行：行注释与块注释里的内容都不算代码
 *
 * 块注释要跨行处理，所以注释中间的行会变成空串。
 * 同时记下每行开始时的花括号深度：顶层类型在类体之外（深度 0），
 * 不缩进的内部类（在类体里）就不会被当成顶层类型。
 * @param content - 源文件内容
 * @returns 逐行的代码与深度
 */
const codeLinesOf = (content: string): CodeLine[] => {
  const lines: CodeLine[] = [];
  let inBlockComment = false;
  let depth = 0;
  for (const raw of content.split(/\r?\n/)) {
    let line = raw;
    if (inBlockComment) {
      const end = line.indexOf('*/');
      if (end < 0) {
        lines.push({ code: '', depth });
        continue;
      }
      inBlockComment = false;
      line = line.slice(end + 2);
    }
    // 行注释：// 之后的内容不算代码（字符串字面量里的 // 不处理，那属于极端情况）
    const lineComment = line.indexOf('//');
    if (lineComment >= 0) line = line.slice(0, lineComment);
    // 块注释开始：本行 /* 之后的内容不算代码
    const blockStart = line.indexOf('/*');
    if (blockStart >= 0) {
      inBlockComment = true;
      line = line.slice(0, blockStart);
    }
    const lineDepth = depth;
    for (const char of line) {
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    lines.push({ code: line, depth: lineDepth });
  }
  return lines;
};

/**
 * 从 .java 源文件的内容里读出包名与顶层类型
 * @param content - 源文件内容
 * @returns 包名与顶层类型
 */
export const parseJavaSource = (content: string): JavaSourceInfo => {
  let packageName = '';
  const types: JavaSourceType[] = [];
  for (const line of codeLinesOf(content)) {
    if (packageName === '') {
      const matched = PACKAGE_PATTERN.exec(line.code);
      if (matched !== null) {
        packageName = matched[1] ?? '';
        continue;
      }
    }
    if (line.depth !== 0) continue;
    const type = TYPE_PATTERN.exec(line.code) ?? ANNOTATION_TYPE_PATTERN.exec(line.code);
    if (type === null) continue;
    const name = type[1];
    if (name === undefined) continue;
    types.push({ name, isPublic: /(^|\s)public\s/.test(line.code) });
  }
  return { packageName, types };
};

/**
 * 按源文件内容算出类全名
 *
 * 选哪个顶层类型当主类：先找与文件名同名的（Java 要求 public 顶层类型与文件名同名），
 * 找不到就取第一个 public 的，再不行取第一个。
 * @param content - 源文件内容
 * @param fileName - 文件名（含 .java）
 * @returns 类全名；认不出任何顶层类型时为 null
 */
export const classNameOfJavaSource = (content: string, fileName: string): string | null => {
  const source = parseJavaSource(content);
  const simpleName = fileName.endsWith('.java') ? fileName.slice(0, -'.java'.length) : fileName;
  const sameName = source.types.find((type) => type.name === simpleName);
  const firstPublic = source.types.find((type) => type.isPublic);
  const chosen = sameName ?? firstPublic ?? source.types[0];
  if (chosen === undefined) return null;
  return source.packageName === '' ? chosen.name : `${source.packageName}.${chosen.name}`;
};
