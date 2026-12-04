/**
 * @file 台账记录复制到剪贴板的文本：单条记录、未发布清单与删除确认
 *
 * 归属：台账组（src/core/ledger/）。界面显示用的格式化（时间、耗时、状态、成功率）在同目录的
 * format.ts，两边不重复实现同一套规则；台账页的展示视图在 src/components/ledger/ledger-view.ts。
 *
 * 全部是纯函数：不改入参、不碰全局状态、不读时钟与宿主 API，
 * 所以界面上显示的与复制出去的永远是同一套口径。
 */
import type { LedgerRecord } from '../../types/config';
import type { NodeResult } from '../../types/run';
import {
  countNodeStatuses,
  formatDuration,
  formatFullTime,
  formatRecordTime,
  formatSuccess,
  isAbortedRun,
  nodeStatusText,
  sortRecordsByTimeDesc,
} from './format';
import { formatLedgerDiffText } from './diff';

/** 一条记录里的全部类：一次热更多个文件时用顿号连起来；没有类名（数据损坏）时给出占位 */
const classNamesText = (record: LedgerRecord): string => record.classNames.join('、') || '（没有类名记录）';

/**
 * 产物清单的文案
 * @param record - 台账记录
 * @returns 产物文案
 */
const classFilesText = (record: LedgerRecord): string => {
  if (record.classFiles.length === 0) return '（无产物记录）';
  return `${record.classFiles.join('、')}（共 ${record.classFiles.length} 个）`;
};

/**
 * 节点行的文案：服务器 / PID / 状态，带 classLoaderHash 与失败原因
 * @param node - 节点结果
 * @returns 一行文字
 */
const nodeLineText = (node: NodeResult): string => {
  const hash = node.classLoaderHash === null ? '' : `（classLoaderHash ${node.classLoaderHash}）`;
  // 成功节点的 message 是 Arthas 的原始输出（retransform success…），写进清单里只会碍眼
  const reason = node.status === 'ok' || node.message === '' ? '' : `：${node.message}`;
  return `  ${node.process.serverName} / PID ${node.process.pid} ${nodeStatusText(node.status)}${hash}${reason}`;
};

/**
 * 一条记录的可读文本（复制到剪贴板用）
 *
 * 记了差异的记录会把差异一并带上：台账是给自己看的补录清单，
 * 差异就是「这次改了什么」，只看类名与节点结果说不上来改了哪几行。
 * @param record - 台账记录
 * @returns 多行文本
 */
export const formatRecordText = (record: LedgerRecord): string => {
  const counts = countNodeStatuses(record.nodes);
  const lines: string[] = [
    `热更新记录 ${formatFullTime(record.at)}`,
    `项目：${record.projectName} / ${record.moduleDir}`,
    `类：${classNamesText(record)}`,
    `产物：${classFilesText(record)}`,
    `耗时：${formatDuration(record.durationMs)}`,
    '节点：',
  ];
  if (record.nodes.length === 0) lines.push('  （没有节点记录）');
  for (const node of record.nodes) lines.push(nodeLineText(node));
  lines.push(`成功率：${formatSuccess(counts)}`);
  if (isAbortedRun(counts)) lines.push('本次运行：被中止（未执行完）');
  lines.push(`状态：${record.released ? '已发布' : '未发布'}`);
  const diffText = formatLedgerDiffText(record.diffs);
  if (diffText !== '') lines.push(`差异：\n${diffText}`);
  return lines.join('\n');
};

/**
 * 当前未发布清单（复制到剪贴板用）：所有未发布记录各一行，新的在前
 * @param records - 全部台账记录
 * @returns 多行文本
 */
export const formatUnreleasedList = (records: readonly LedgerRecord[]): string => {
  const unreleased = sortRecordsByTimeDesc(records.filter((record) => !record.released));
  const lines: string[] = [`未发布热更新清单（共 ${unreleased.length} 条）`];
  if (unreleased.length === 0) {
    lines.push('（没有未发布的热更新记录）');
    return lines.join('\n');
  }
  unreleased.forEach((record, index) => {
    const counts = countNodeStatuses(record.nodes);
    lines.push(
      `${index + 1}. ${formatFullTime(record.at)}  ${record.projectName} / ${record.moduleDir}  ${classNamesText(record)}  ${formatSuccess(counts)}  耗时 ${formatDuration(record.durationMs)}`,
    );
  });
  return lines.join('\n');
};

/**
 * 删除记录的二次确认文案
 *
 * 只写类名不够：同一个类被反复热更多次时，用户分不清删的是哪一条，
 * 所以把时间、项目与模块、涉及的服务器一并写上。
 * @param record - 待删除的记录
 * @returns 确认文案
 */
export const formatDeleteConfirm = (record: LedgerRecord): string => {
  const servers = [...new Set(record.nodes.map((node) => node.process.serverName))];
  const serverText = servers.length === 0 ? '没有节点记录' : `涉及 ${servers.join('、')}`;
  return `确定删除 ${formatRecordTime(record.at)} 的「${record.projectName} / ${record.moduleDir}」热更新记录吗？类 ${classNamesText(record)}，${serverText}。删除后无法恢复。`;
};
