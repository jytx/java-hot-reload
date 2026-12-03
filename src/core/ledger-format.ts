/**
 * @file 台账页的纯格式化：时间 / 耗时 / class 数 / 节点状态与成功率，以及复制到剪贴板的文本
 *
 * 归属：台账页组。全部是纯函数——不改入参、不碰全局状态、不读时钟与宿主 API，
 * 所以同一批记录无论在界面上显示还是复制到剪贴板，用的都是同一套规则，两边不会对不上。
 *
 * 时间一律按本机时区显示：台账是给自己看的补录清单，不是对外的审计报告。
 * 界面上的展示视图（按服务器分组、class 数、短名等）在 src/components/ledger/ledger-view.ts，
 * 不在本文件里——本文件只留复制文本要用到的规则与共用的统计口径。
 *
 * 成功率的口径：成功节点数 ÷ 全部节点数（与热更新页的结果条一致，热更新页是 succeeded/total）。
 * 不把「未执行」排除在分母外——那台服务器根本没拿到新 class 时，
 * 显示成「成功 1/1（100%）」会与事实相反。
 */
import type { LedgerRecord } from '../types/config';
import type { NodeResult, RunStatus } from '../types/run';

/** 状态色调：对应 main.css 里的 .ok-text / .danger-text / .warn-text / .muted / .faint */
export type LedgerTone = 'ok' | 'danger' | 'warn' | 'info' | 'muted' | 'faint';

/** 节点状态的计数 */
export interface LedgerStatusCounts {
  /** 节点总数（成功率的母） */
  readonly total: number;
  readonly ok: number;
  readonly failed: number;
  /** 未执行、但有原因说明的节点（如「该服务器上传失败，已跳过」）：目标没拿到新 class，算没成功 */
  readonly skippedWithReason: number;
  /** 未执行、且没有原因说明的节点：没轮到执行（失败即停或被中止） */
  readonly notReached: number;
}

// ---- 基础格式化 ----

/** 补零到两位 */
const pad2 = (value: number): string => (value < 10 ? `0${value}` : String(value));

/**
 * 记录时间在界面上的显示：月-日 时:分
 * @param at - 毫秒时间戳
 * @returns 时间文案；时间戳非法时返回占位符
 */
export const formatRecordTime = (at: number): string => {
  if (!Number.isFinite(at) || at <= 0) return '—';
  const date = new Date(at);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

/**
 * 记录时间在复制文本里的显示：年-月-日 时:分:秒
 * 带上年份与秒，避免隔天复制时看不出是哪一次
 * @param at - 毫秒时间戳
 * @returns 时间文案；时间戳非法时返回占位符
 */
export const formatFullTime = (at: number): string => {
  if (!Number.isFinite(at) || at <= 0) return '时间未知';
  const date = new Date(at);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
};

/**
 * 耗时的显示：不足 1 秒用毫秒，否则用秒（整秒不带小数）
 * @param ms - 毫秒数
 * @returns 耗时文案；数值非法时返回占位符
 */
export const formatDuration = (ms: number): string => {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)} 秒`;
};

/**
 * 节点状态的中文说明
 * @param status - 节点状态
 * @returns 状态文案
 */
export const nodeStatusText = (status: RunStatus): string => {
  switch (status) {
    case 'ok':
      return '成功';
    case 'failed':
      return '失败';
    case 'skipped':
      return '未执行';
    case 'running':
      return '执行中';
    case 'pending':
      return '待执行';
    default:
      // 兜底：RunStatus 以后扩容而这里没跟上时，不至于渲染出 undefined
      return '未知';
  }
};

/**
 * 节点状态的色调
 * @param status - 节点状态
 * @returns 色调
 */
export const nodeStatusTone = (status: RunStatus): LedgerTone => {
  switch (status) {
    case 'ok':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'skipped':
      return 'faint';
    case 'running':
      return 'info';
    case 'pending':
      return 'muted';
    default:
      return 'muted';
  }
};

// ---- 汇总 ----

/**
 * 统计节点各状态的数量
 * @param nodes - 节点结果
 * @returns 计数
 */
export const countNodeStatuses = (nodes: readonly NodeResult[]): LedgerStatusCounts => {
  let ok = 0;
  let failed = 0;
  let skippedWithReason = 0;
  let notReached = 0;
  for (const node of nodes) {
    switch (node.status) {
      case 'ok':
        ok += 1;
        break;
      case 'failed':
        failed += 1;
        break;
      case 'skipped':
        // 链路用「有没有原因」区分两种未执行：上传失败（有原因）与没轮到执行（无原因）
        if (node.message === '') notReached += 1;
        else skippedWithReason += 1;
        break;
      default:
        // pending / running：链路不会写进台账，真出现时按「没执行完」算，保守一些
        notReached += 1;
        break;
    }
  }
  return { total: nodes.length, ok, failed, skippedWithReason, notReached };
};

/**
 * 成功率：成功节点数 ÷ 全部节点数；一个节点都没有时没有成功率
 * @param counts - 节点计数
 * @returns 0 ~ 1 的比率，或 null
 */
export const successRate = (counts: LedgerStatusCounts): number | null =>
  counts.total === 0 ? null : counts.ok / counts.total;

/**
 * 成功率的文案
 * @param counts - 节点计数
 * @returns 如「成功 3/5（60%）」；没有节点时为「无节点」
 */
export const formatSuccess = (counts: LedgerStatusCounts): string => {
  if (counts.total === 0) return '无节点';
  const percent = Math.round((counts.ok / counts.total) * 100);
  return `成功 ${counts.ok}/${counts.total}（${percent}%）`;
};

/**
 * 这次运行是不是被中止了（没跑完）
 *
 * 判定依据：链路里「失败即停」与「被中止」都会把后面的节点记成没有原因的未执行，
 * 但失败即停时一定有一个失败节点。所以「有没轮到的节点、又没有失败节点」就是被中止。
 * 真正的中止标记在 ExecuteResult.cancelled 里，但台账记录没有这个字段（契约缺口），
 * 这里只能按节点状态推断。
 * @param counts - 节点计数
 * @returns 是否被中止
 */
export const isAbortedRun = (counts: LedgerStatusCounts): boolean =>
  counts.notReached > 0 && counts.failed === 0;

// ---- 排序与筛选 ----

/**
 * 按时间倒序（新的在前）。时间相同的保持原顺序（数组排序是稳定的）
 * @param records - 台账记录
 * @returns 排好序的新数组；不改入参
 */
export const sortRecordsByTimeDesc = (records: readonly LedgerRecord[]): LedgerRecord[] =>
  [...records].sort((left, right) => right.at - left.at);

/**
 * 按「仅看未发布」筛选
 *
 * keepReleasedIds：本次会话里刚标记为「已发布」的记录 id——它们仍留在列表里。
 * 否则标记后这一行会立刻消失、下一行上移到同一位置，用户连点两下就会把下一条也标成已发布。
 * @param records - 台账记录
 * @param onlyUnreleased - 是否只保留未发布的记录
 * @param keepReleasedIds - 即使已发布也要留在列表里的记录 id
 * @returns 筛选后的新数组；不改入参
 */
export const filterRecords = (
  records: readonly LedgerRecord[],
  onlyUnreleased: boolean,
  keepReleasedIds: readonly string[],
): LedgerRecord[] => {
  if (!onlyUnreleased) return [...records];
  const keep = new Set(keepReleasedIds);
  return records.filter((record) => !record.released || keep.has(record.id));
};

// ---- 复制到剪贴板的文本 ----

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
