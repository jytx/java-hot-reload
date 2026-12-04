/**
 * @file 台账里记的代码差异：把差异源变成台账要存的行级差异，并生成可读文本
 *
 * 归属：台账组（src/core/ledger/）。热更新页的差异视图在 src/core/diff-view.ts，
 * 这里只做「台账要记什么」这一层：行级差异怎么存、怎么按类分节、怎么写成人能读的文本。
 *
 * 台账是长期累积的清单，所以只存变更块及其上下各几行，不存整份反编译源码——
 * 一次热更多个类、多台服务器各一份全文，存下去很快就把存储撑大。
 * 全部是纯函数：不改入参、不碰全局状态。
 */
import type { DiffSource } from '../../types/run';
import type { LedgerDiff, LedgerDiffLine } from '../../types/diff';
import { buildDiffRows, diffSignOf, type DiffStats } from '../diff-view';

/**
 * 两端源码的行级差异（去掉「省略若干行」的提示行，只留真正的行）
 * @param oldSource - 旧版本源码（服务器当前运行版本）
 * @param newSource - 新版本源码（本地编译结果）
 * @param contextLines - 变更块上下各保留几行
 * @returns 差异行
 */
const ledgerLinesOf = (
  oldSource: string,
  newSource: string,
  contextLines: number,
): LedgerDiffLine[] =>
  buildDiffRows(oldSource, newSource, contextLines).flatMap((row) =>
    row.kind === 'line' ? [{ change: row.change, lineNumber: row.lineNumber, text: row.text }] : [],
  );

/**
 * 把各服务器的差异源整理成台账要记的形态：行级差异（变更块 + 上下文）
 * @param diffs - 各服务器、各个类的差异源
 * @param contextLines - 变更块上下各保留几行
 * @returns 台账里记的差异条目（顺序与传入一致）
 */
export const buildLedgerDiffs = (diffs: readonly DiffSource[], contextLines: number): LedgerDiff[] =>
  diffs.map((diff) => ({
    className: diff.className,
    serverId: diff.serverId,
    serverName: diff.serverName,
    pid: diff.pid,
    error: diff.ok ? null : (diff.error ?? '取差异失败'),
    lines: diff.ok ? ledgerLinesOf(diff.oldSource, diff.newSource, contextLines) : [],
  }));

/** 台账里记的差异按类分节 */
export interface LedgerDiffSection {
  readonly className: string;
  readonly diffs: readonly LedgerDiff[];
}

/**
 * 台账里记的差异按类分节：一次热更多个文件时台账里按类分开看
 * @param diffs - 台账里记的差异条目
 * @returns 按类的分节（类按首次出现的顺序）
 */
export const groupLedgerDiffsByClass = (diffs: readonly LedgerDiff[]): LedgerDiffSection[] => {
  const classNames: string[] = [];
  for (const diff of diffs) {
    if (!classNames.includes(diff.className)) classNames.push(diff.className);
  }
  return classNames.map((className) => ({
    className,
    diffs: diffs.filter((diff) => diff.className === className),
  }));
};

/**
 * 台账里记的差异的增删行数合计
 * @param diffs - 台账里记的差异条目
 * @returns 增删行数
 */
export const countLedgerDiffStats = (diffs: readonly LedgerDiff[]): DiffStats => {
  let added = 0;
  let removed = 0;
  for (const diff of diffs) {
    for (const line of diff.lines) {
      if (line.change === 'add') added += 1;
      else if (line.change === 'del') removed += 1;
    }
  }
  return { added, removed };
};

/**
 * 台账里记的差异的可读文本（复制到剪贴板用）
 * @param diffs - 台账里记的差异条目
 * @returns 多行文本；没有差异时为空串
 */
export const formatLedgerDiffText = (diffs: readonly LedgerDiff[]): string => {
  if (diffs.length === 0) return '';
  const lines: string[] = ['差异行号：新增行与上下文行是本地编译结果的行号，删除行是服务器当前运行版本的行号'];
  for (const section of groupLedgerDiffsByClass(diffs)) {
    lines.push(`类 ${section.className}`);
    for (const diff of section.diffs) {
      lines.push(`  ${diff.serverName} / PID ${diff.pid}`);
      if (diff.error !== null) {
        lines.push(`    取差异失败：${diff.error}`);
        continue;
      }
      if (diff.lines.length === 0) {
        lines.push('    （当前运行版本与本地编译结果一致）');
        continue;
      }
      for (const line of diff.lines) {
        const number = String(line.lineNumber).padStart(4, ' ');
        lines.push(`    ${diffSignOf(line.change)} ${number}  ${line.text}`);
      }
    }
  }
  return lines.join('\n');
};
