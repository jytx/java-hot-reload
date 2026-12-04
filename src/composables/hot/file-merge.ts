/**
 * @file 文件列表的合并规则（纯函数）：把拖入 / 粘贴 / 选中的路径并入已选列表
 *
 * 规则：
 * - 不是 .java、不在任何项目下、不是标准 Maven 布局 → 拒绝，原因沿用识别的文案；
 * - 与列表里的文件不在同一个模块 → 拒绝：一次只能热更一个模块的文件，目标节点是按模块探测的；
 * - 已经在列表里 → 跳过（同一个文件热更两遍没有意义，产物还会收集两遍）。
 * 合法性全部交给 core/java/path.ts 的 identifyTarget，这里不另写一套识别规则；
 * 查磁盘（文件在不在）也不在这里做：那是调用方的事。
 */
import type { ProjectConfig } from '../../types/config';
import { moduleUnboundNoticeOf, normalizePath, identifyTarget, type IdentifiedTarget } from '../../core/java/path';
import { EMPTY_HOT_TARGET, type HotFile, type HotTarget } from '../../components/hot/hot-rules';

/**
 * 页面上的「模块没绑定」提示：列表里有文件、且它们所属的模块还没绑定到项目时给出
 * @param target - 文件列表共同归属的项目与模块
 * @param hasFiles - 列表里有没有文件
 * @returns 提示文案；不需要提示时为空串
 */
export const moduleNoticeOf = (target: HotTarget, hasFiles: boolean): string =>
  hasFiles && target.project !== null && target.module === null ? moduleUnboundNoticeOf(target) : '';

/** 一个文件没能加入列表的原因 */
export interface RejectedFile {
  readonly path: string;
  readonly reason: string;
}

/**
 * 多行文本里的路径：粘贴进来的文本按行拆开，去掉首尾空白与空行
 * @param text - 粘贴的文本（每行一个路径）
 * @returns 路径列表
 */
export const linesOf = (text: string): string[] =>
  text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');

/** 合并的结果 */
export interface FileMergePlan {
  /** 合并后的文件列表（原有顺序在前，新加入的在后） */
  readonly files: readonly HotFile[];
  /** 合并后共同归属的项目与模块；一个文件都没有时是空目标 */
  readonly target: HotTarget;
  /** 没能加入的文件与原因 */
  readonly rejected: readonly RejectedFile[];
  /** 因为已经在列表里而跳过的个数 */
  readonly duplicates: number;
}

/** 识别结果里与「项目 + 模块」有关的部分 */
const toHotTarget = (identified: IdentifiedTarget): HotTarget => ({
  project: identified.project,
  module: identified.module,
  moduleName: identified.moduleName,
});

/**
 * 两个目标是不是同一个项目的同一个模块（模块有没有绑定不影响判断）
 * @param left - 一个目标
 * @param right - 另一个目标
 * @returns 是同一个模块时为 true
 */
const sameModuleOf = (left: HotTarget, right: HotTarget): boolean =>
  left.project?.id === right.project?.id && left.moduleName === right.moduleName;

/**
 * 不在同一模块时的拒绝原因：说清楚列表里的文件属于哪个模块、该怎么办
 * @param target - 列表里文件共同归属的模块
 * @returns 原因
 */
const otherModuleReasonOf = (target: HotTarget): string =>
  `一次只能热更同一个模块的文件：已选的文件都属于模块「${target.moduleName}」。` +
  '请把它单独热更，或先移除现有文件';

/**
 * 把一批路径并入已有的文件列表
 * @param current - 已选的文件
 * @param currentTarget - 已选文件共同归属的项目与模块（current 为空时不会被用到）
 * @param incoming - 新拖入 / 粘贴 / 选中的路径
 * @param projects - 当前全部项目配置
 * @returns 合并结果：新列表、归属、被拒绝的文件与原因
 */
export const planFileMerge = (
  current: readonly HotFile[],
  currentTarget: HotTarget,
  incoming: readonly string[],
  projects: readonly ProjectConfig[],
): FileMergePlan => {
  const files: HotFile[] = [...current];
  const rejected: RejectedFile[] = [];
  // 模块的基准：列表里已有文件时用它们的模块，否则用本批第一个合法文件的模块
  let target: HotTarget = current.length > 0 ? currentTarget : EMPTY_HOT_TARGET;
  let duplicates = 0;
  for (const raw of incoming) {
    const identity = identifyTarget(raw, projects);
    if (!identity.ok) {
      rejected.push({ path: raw, reason: identity.error });
      continue;
    }
    const identified = identity.target;
    if (target.project === null) {
      target = toHotTarget(identified);
    } else if (!sameModuleOf(target, toHotTarget(identified))) {
      rejected.push({ path: raw, reason: otherModuleReasonOf(target) });
      continue;
    }
    const path = normalizePath(raw);
    if (files.some((file) => file.path === path)) {
      duplicates += 1;
      continue;
    }
    files.push({ path, className: identified.className });
  }
  return { files, target, rejected, duplicates };
};

/**
 * 从列表里移除一个文件；移除后列表为空时归属也清空（其余文件仍在同一个模块，归属不变）
 * @param current - 已选的文件
 * @param currentTarget - 已选文件共同归属的项目与模块
 * @param path - 要移除的文件路径
 * @returns 移除后的文件列表与归属
 */
export const removeFileOf = (
  current: readonly HotFile[],
  currentTarget: HotTarget,
  path: string,
): { readonly files: readonly HotFile[]; readonly target: HotTarget } => {
  const files = current.filter((file) => file.path !== path);
  return { files, target: files.length === 0 ? EMPTY_HOT_TARGET : currentTarget };
};

/**
 * 没能加入的文件的提示文案（一次把原因都说出来，界面用 toast 显示）
 * @param rejected - 被拒绝的文件与原因
 * @param duplicates - 因为已经在列表里而跳过的个数
 * @returns 文案；没有被拒绝的文件时为空串
 */
export const rejectionNoticeOf = (rejected: readonly RejectedFile[], duplicates: number): string => {
  if (rejected.length === 0 && duplicates === 0) return '';
  const fileNameOf = (path: string): string => path.split('/').pop() ?? path;
  const parts: string[] = [];
  if (rejected.length > 0) {
    const firstReason = rejected[0]?.reason ?? '';
    // 多个文件的拒绝原因常常是同一句（比如都不在项目下）：只说一遍，免得提示被同一句话刷屏
    const detail = rejected.every((item) => item.reason === firstReason)
      ? `${rejected.map((item) => fileNameOf(item.path)).join('、')}：${firstReason}`
      : rejected.map((item) => `${fileNameOf(item.path)}：${item.reason}`).join('；');
    parts.push(`${rejected.length} 个文件没有加入（${detail}）`);
  }
  if (duplicates > 0) parts.push(`${duplicates} 个文件已经在列表里，已跳过`);
  return parts.join('；');
};
