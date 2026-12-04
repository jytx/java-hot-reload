/**
 * @file 生产环境确认框的差异视图数据（纯函数）：行级 diff、变更块折叠、服务器合并
 *
 * 两边的源码都用 Arthas 自带的反编译器反编译出来：服务器当前运行版本是 dump 落盘的内存字节码
 * （含此前热更过的结果），本地新编译版本是刚上传的 class，两端都走独立入口 HrDecompile。
 * 同一套反编译器、同一份 arthas-core.jar，格式差异相互抵消，
 * 行级 diff 只剩真实改动（已实测，见 discuss/java-hot-reload-实施约定.md §5.6）。
 *
 * 本文件只做展示用的数据准备：算出要显示哪些行、怎么编号、增删统计、把「当前运行版本一致」的服务器合并。
 */
import { diffLines } from 'diff';
import type { DiffSource } from '../types/run';

/**
 * 变更块上下各保留几行
 *
 * 热更新页的确认框、「代码差异」预览框与台账记差异都用这个口径：
 * 只看变更块前后几行就够判断改动，完整源码在界面上反而把重点淹掉。
 */
export const DIFF_CONTEXT_LINES = 3;

/** 差异视图里的一行：要么是一行源码，要么是「省略若干行未变更」的提示 */
export type DiffRow =
  | {
      readonly kind: 'line';
      /** 行号：上下文行与新增行取新版本行号，删除行取旧版本行号 */
      readonly lineNumber: number;
      readonly text: string;
      readonly change: 'context' | 'add' | 'del';
    }
  | { readonly kind: 'gap'; readonly omitted: number };

/** 增删行数统计 */
export interface DiffStats {
  readonly added: number;
  readonly removed: number;
}

/** 一组差异：当前运行版本一致的服务器合并成一份展示 */
export interface DiffGroup {
  /** 该组包含的服务器名 */
  readonly serverNames: readonly string[];
  /** 取差异失败时的原因；成功时为 null */
  readonly error: string | null;
  /** 要展示的行 */
  readonly rows: readonly DiffRow[];
  /** 增删行数统计 */
  readonly stats: DiffStats;
}

/** 折叠前的差异条目 */
interface DiffEntry {
  readonly change: 'context' | 'add' | 'del';
  readonly text: string;
  readonly lineNumber: number;
}

/**
 * 把一段文本切成行（去掉结尾那个不是行的空串）
 * @param text - 文本
 * @returns 行数组
 */
const splitLines = (text: string): string[] => {
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/**
 * 算出两段源码的行级差异条目（未折叠，每一行都有行号）
 * @param oldSource - 旧版本源码
 * @param newSource - 新版本源码
 * @returns 差异条目
 */
const entriesOf = (oldSource: string, newSource: string): DiffEntry[] => {
  const changes = diffLines(oldSource, newSource);
  const entries: DiffEntry[] = [];
  let oldLine = 1;
  let newLine = 1;
  for (const change of changes) {
    const lines = splitLines(change.value);
    if (change.added) {
      for (const text of lines) {
        entries.push({ change: 'add', text, lineNumber: newLine });
        newLine += 1;
      }
    } else if (change.removed) {
      for (const text of lines) {
        entries.push({ change: 'del', text, lineNumber: oldLine });
        oldLine += 1;
      }
    } else {
      for (const text of lines) {
        entries.push({ change: 'context', text, lineNumber: newLine });
        oldLine += 1;
        newLine += 1;
      }
    }
  }
  return entries;
};

/**
 * 算出要展示的行：只保留变更块及其上下各 contextLines 行，块之间用「省略若干行」的提示连起来
 *
 * 两边完全一致时返回空数组（界面据此显示「当前版本与本地编译结果一致」）。
 * @param oldSource - 旧版本源码（服务器当前运行版本）
 * @param newSource - 新版本源码（本地编译结果）
 * @param contextLines - 变更块上下各保留几行
 * @returns 展示用的行
 */
export const buildDiffRows = (
  oldSource: string,
  newSource: string,
  contextLines: number,
): DiffRow[] => {
  const entries = entriesOf(oldSource, newSource);
  const changedIndexes = entries
    .map((entry, index) => (entry.change === 'context' ? -1 : index))
    .filter((index) => index >= 0);
  if (changedIndexes.length === 0) return [];
  // 变更块向两边扩展 contextLines 行，再把相邻或重叠的区间合并
  const ranges: { start: number; end: number }[] = [];
  for (const index of changedIndexes) {
    const start = Math.max(0, index - contextLines);
    const end = Math.min(entries.length - 1, index + contextLines);
    const last = ranges[ranges.length - 1];
    if (last !== undefined && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }
  const rows: DiffRow[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) rows.push({ kind: 'gap', omitted: range.start - cursor });
    for (let index = range.start; index <= range.end; index += 1) {
      const entry = entries[index];
      if (entry === undefined) continue;
      rows.push({ kind: 'line', lineNumber: entry.lineNumber, text: entry.text, change: entry.change });
    }
    cursor = range.end + 1;
  }
  return rows;
};

/**
 * 统计增删行数
 * @param rows - 展示用的行
 * @returns 增删行数
 */
export const countDiffStats = (rows: readonly DiffRow[]): DiffStats => {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind !== 'line') continue;
    if (row.change === 'add') added += 1;
    else if (row.change === 'del') removed += 1;
  }
  return { added, removed };
};

/**
 * 把各生产服务器的差异整理成若干组：当前运行版本一致的服务器合并成一份，取差异失败的单独一组
 * @param diffs - 各生产服务器的差异源
 * @param contextLines - 变更块上下各保留几行
 * @returns 差异分组
 */
export const groupDiffs = (diffs: readonly DiffSource[], contextLines: number): DiffGroup[] => {
  const names: string[][] = [];
  const errors: (string | null)[] = [];
  const rowSets: DiffRow[][] = [];
  const statSets: DiffStats[] = [];
  const indexByKey = new Map<string, number>();
  for (const diff of diffs) {
    if (!diff.ok) {
      names.push([diff.serverName]);
      errors.push(diff.error ?? '取差异失败');
      rowSets.push([]);
      statSets.push({ added: 0, removed: 0 });
      continue;
    }
    const rows = buildDiffRows(diff.oldSource, diff.newSource, contextLines);
    const key = JSON.stringify(rows);
    const existing = indexByKey.get(key);
    if (existing !== undefined) {
      names[existing]?.push(diff.serverName);
      continue;
    }
    indexByKey.set(key, names.length);
    names.push([diff.serverName]);
    errors.push(null);
    rowSets.push(rows);
    statSets.push(countDiffStats(rows));
  }
  return names.map((serverNames, index) => ({
    serverNames,
    error: errors[index] ?? null,
    rows: rowSets[index] ?? [],
    stats: statSets[index] ?? { added: 0, removed: 0 },
  }));
};

/**
 * 分组的标题：多台服务器合并时说明是「当前版本一致」
 * @param group - 差异分组
 * @returns 标题文字
 */
export const groupLabelOf = (group: DiffGroup): string => {
  const names = group.serverNames.join('、');
  return group.serverNames.length > 1 ? `${names}（当前版本一致，合并展示）` : names;
};

/** 一个类的差异：这个类在各生产服务器上的分组（一次热更多个文件时，确认框按类分节展示） */
export interface ClassDiffSection {
  readonly className: string;
  readonly groups: readonly DiffGroup[];
}

/**
 * 把各生产服务器、各个类的差异整理成按类分节：每个类下面再按「当前运行版本一致」合并服务器
 * @param diffs - 各生产服务器、各个类的差异源
 * @param contextLines - 变更块上下各保留几行
 * @returns 按类的差异分节（类按首次出现的顺序）
 */
export const groupDiffsByClass = (diffs: readonly DiffSource[], contextLines: number): ClassDiffSection[] => {
  const classNames: string[] = [];
  for (const diff of diffs) {
    if (!classNames.includes(diff.className)) classNames.push(diff.className);
  }
  return classNames.map((className) => ({
    className,
    groups: groupDiffs(
      diffs.filter((diff) => diff.className === className),
      contextLines,
    ),
  }));
};

/**
 * 全部分节的增删行数合计（按合并后的分组算，与正文展示的一致）
 * @param sections - 按类的差异分节
 * @returns 增删行数
 */
export const totalDiffStatsOf = (sections: readonly ClassDiffSection[]): DiffStats => {
  let added = 0;
  let removed = 0;
  for (const section of sections) {
    for (const group of section.groups) {
      added += group.stats.added;
      removed += group.stats.removed;
    }
  }
  return { added, removed };
};

/**
 * 差异行的前缀符号：新增 +、删除 -、上下文留空
 * @param change - 行类型
 * @returns 符号
 */
export const diffSignOf = (change: 'context' | 'add' | 'del'): string => {
  if (change === 'add') return '+';
  if (change === 'del') return '-';
  return ' ';
};
