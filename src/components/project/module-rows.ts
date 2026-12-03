/**
 * @file 项目页的纯函数：模块行的默认进程特征、扫描模块的合并、mvn 参数的文本与数组互转
 *
 * 都是纯函数：不改入参、不碰全局状态，单测直接覆盖（见 test/components/project/）。
 * 「扫描模块」的结果要并进已有的模块行，已有的行必须原样保留——
 * 用户可能已经改过进程特征或勾好了服务器，扫描不该把人家的编辑冲掉。
 */
import type { ModuleBinding } from '../../types/config';
import { createEmptyModule } from '../../types/config';

/** 正则元字符：模块目录里出现这些字符时要转义 */
const REGEXP_META = /[.*+?^${}()|[\]\\]/g;

/**
 * 转义正则元字符
 *
 * 扫描生成的默认特征是「java.*<模块目录>」，模块目录里带 . ( ) [ ] 时不能直接拼进去：
 * 「demo.order」会把点当成通配（连 demoXorder.jar 一起命中），「demo(v2」会直接生成非法正则。
 * @param text - 原始文本
 * @returns 可安全用作正则字面量的文本
 */
export const escapeRegExp = (text: string): string => text.replace(REGEXP_META, '\\$&');

/**
 * 模块的默认进程特征：java.*<模块目录>（模块目录按正则字面量转义）
 * 特征是对完整命令行做正则匹配，所以 java.* 开头能命中任何 java 进程，
 * 后面跟模块目录就能把本模块的进程挑出来。
 * @param moduleDir - 模块目录（相对工程根目录，如 demo-order）
 * @returns 默认进程特征
 */
export const defaultProcessPattern = (moduleDir: string): string => `java.*${escapeRegExp(moduleDir.trim())}`;

/**
 * 新建一行模块绑定：模块目录给定时特征用默认值，服务器先不选（由用户勾选）
 * @param moduleDir - 模块目录
 * @returns 新的模块绑定
 */
export const createModuleRow = (moduleDir: string): ModuleBinding => ({
  ...createEmptyModule(),
  moduleDir: moduleDir.trim(),
  processPattern: defaultProcessPattern(moduleDir),
});

/**
 * 把扫描到的模块目录并进已有的模块行。
 *
 * 规则：已有的模块目录不再重复添加（也不覆盖用户改过的特征与服务器）；
 * 扫描结果里没有的模块目录追加成新行，特征用默认值。
 * @param existing - 已有的模块行
 * @param scanned - 扫描到的模块目录（相对工程根目录）
 * @returns 合并后的模块行（新数组；已有的行是原对象引用，调用方自行决定要不要复制）
 */
export const mergeScannedModules = (
  existing: readonly ModuleBinding[],
  scanned: readonly string[],
): ModuleBinding[] => {
  const known = new Set(existing.map((module) => module.moduleDir.trim()));
  const added: ModuleBinding[] = [];
  for (const dir of scanned) {
    const moduleDir = dir.trim();
    if (moduleDir === '' || known.has(moduleDir)) continue;
    known.add(moduleDir);
    added.push(createModuleRow(moduleDir));
  }
  return added.length === 0 ? [...existing] : [...existing, ...added];
};

/** mvn 参数的解析结果：引号没闭合等问题的原因直接给用户看 */
export type MvnArgsResult =
  | { readonly ok: true; readonly args: readonly string[] }
  | { readonly ok: false; readonly error: string };

/**
 * 解析 mvn 参数文本：按 shell 的习惯切分，带空格的参数用引号括起来
 *
 * 宿主把 mvnArgs 逐项当独立参数传给 mvn，所以「-Dfoo="a b"」必须切成一个参数
 * （含空格的参数被切成两个，编译就会拿到被拆坏的参数）。
 * @param text - 输入框里的文本
 * @returns 参数数组，或引号没闭合等原因
 */
export const parseMvnArgs = (text: string): MvnArgsResult => {
  const args: string[] = [];
  let current = '';
  let hasCurrent = false;
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    // 反斜杠：转义下一个字符（\" 是引号本身，\\ 是反斜杠本身）
    if (char === '\\') {
      const next = text[index + 1];
      if (next === undefined) return { ok: false, error: 'mvn 参数里有以反斜杠结尾的转义' };
      current += next;
      hasCurrent = true;
      index += 1;
      continue;
    }
    if (quote !== null) {
      if (char === quote) {
        quote = null;
        continue;
      }
      current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasCurrent = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasCurrent) {
        args.push(current);
        current = '';
        hasCurrent = false;
      }
      continue;
    }
    current += char;
    hasCurrent = true;
  }
  if (quote !== null) return { ok: false, error: 'mvn 参数里有没闭合的引号' };
  if (hasCurrent) args.push(current);
  return { ok: true, args };
};

/**
 * mvn 参数：数组还原成输入框里的一行文本
 *
 * 含空格或引号的参数用双引号括起来（内部引号转义），这样 parseMvnArgs 与它互为逆运算。
 * @param args - 参数数组
 * @returns 一行文本
 */
export const formatMvnArgs = (args: readonly string[]): string =>
  args
    .map((arg) => {
      if (arg === '') return '""';
      if (!/[\s"\\]/.test(arg)) return arg;
      return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    })
    .join(' ');
