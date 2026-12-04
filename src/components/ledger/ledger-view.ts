/**
 * @file 台账页的展示视图：把一条台账记录变成界面上要渲染的结构（按服务器分组的节点结果、记下的差异等）
 *
 * 归属：台账页组。页签专属的展示逻辑放在页签自己的目录里（实施约定 §4），
 * 通用的格式化规则在 src/core/ledger/format.ts，复制文本在 src/core/ledger/text.ts，
 * 三者不重复实现同一套规则。
 * 全部是纯函数：不改入参、不碰全局状态。
 */
import type { LedgerRecord } from '../../types/config';
import type { LedgerDiffLine } from '../../types/diff';
import type { NodeResult, RunStatus } from '../../types/run';
import {
  countNodeStatuses,
  formatDuration,
  formatRecordTime,
  formatSuccess,
  isAbortedRun,
  nodeStatusText,
  nodeStatusTone,
  type LedgerTone,
} from '../../core/ledger/format';
import { groupLedgerDiffsByClass } from '../../core/ledger/diff';

// ---- 只服务界面显示的格式化（复制文本用不到，放在页签目录里）----

/**
 * class 文件数量的显示
 * @param count - class 文件个数
 * @returns 数量文案
 */
export const formatClassCount = (count: number): string => `${count} 个 class`;

/**
 * 服务器的短名：IPv4 取最后一段（192.168.1.101 -> 101），其它名称原样返回
 *
 * 注意：真实链路里的服务器名是用户自己填的（不一定是 IP），末段相同的两个网段
 * （192.168.1.101 与 10.1.2.101）短名会撞车，由 resolveLabels 在同一批记录里改用全名。
 * @param serverName - 服务器名称
 * @returns 短名
 */
export const shortServerLabel = (serverName: string): string => {
  const parts = serverName.split('.');
  const isIpv4 = parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part));
  return isIpv4 ? parts[3] : serverName;
};

/**
 * 未执行节点的原因文案：链路给未执行节点的文案以「，已跳过」结尾，
 * 界面上已经写了「未执行」，重复一遍反而啰嗦，这里去掉尾巴
 * @param message - 节点结果里的 message
 * @returns 去掉重复后缀后的原因文案
 */
export const skipReasonText = (message: string): string =>
  message.endsWith('，已跳过') ? message.slice(0, -'，已跳过'.length) : message;

/** 一个节点在台账里的展示视图 */
export interface LedgerNodeView {
  readonly serverId: string;
  /** 服务器全名，如 192.168.1.101 */
  readonly serverName: string;
  /** 服务器短名（布局图里的 101）；不是 IPv4 时与全名相同；短名撞车时也用全名 */
  readonly serverLabel: string;
  readonly pid: number;
  readonly status: RunStatus;
  /** 状态的中文说明，如「成功」「失败」「未执行」 */
  readonly statusText: string;
  readonly tone: LedgerTone;
  readonly classLoaderHash: string | null;
  /** 未执行的原因（如「该服务器上传失败，已跳过」）；成功节点是 Arthas 的原始输出 */
  readonly message: string;
}

/** 一台服务器上的节点结果 */
export interface LedgerServerView {
  readonly serverId: string;
  readonly serverName: string;
  readonly serverLabel: string;
  readonly nodes: readonly LedgerNodeView[];
}

/** 一条台账记录的展示视图 */
export interface LedgerRecordView {
  readonly record: LedgerRecord;
  /** 界面上的时间：月-日 时:分 */
  readonly timeText: string;
  readonly durationText: string;
  readonly classCountText: string;
  /** 按服务器分组后的节点结果 */
  readonly servers: readonly LedgerServerView[];
  /** 成功率文案，如「成功 3/5（60%）」 */
  readonly successText: string;
  /** 这次运行是不是被中止了（没跑完） */
  readonly aborted: boolean;
  /** 本次记下的代码差异（按类分节）；没记差异时是空数组 */
  readonly diffClasses: readonly LedgerDiffClassView[];
  /** 差异里新增的行数合计 */
  readonly diffAdded: number;
  /** 差异里删除的行数合计 */
  readonly diffRemoved: number;
}

/** 台账里记的一台服务器上的差异 */
export interface LedgerDiffServerView {
  /** 服务器短名（与节点结果那行一致；不是 IPv4 时与全名相同） */
  readonly serverLabel: string;
  /** 取差异的那个节点的进程号 */
  readonly pid: number;
  /** 取差异失败时的原因；成功时为 null */
  readonly error: string | null;
  /** 差异行：变更块及其上下各几行 */
  readonly lines: readonly LedgerDiffLine[];
  /** 新增行数 */
  readonly added: number;
  /** 删除行数 */
  readonly removed: number;
}

/** 台账里记的差异（按类分节）：一次热更多个文件时按类分开看 */
export interface LedgerDiffClassView {
  readonly className: string;
  readonly servers: readonly LedgerDiffServerView[];
}

/**
 * 服务器的短名：同一批记录里短名撞车时（如 192.168.1.101 与 10.1.2.101 都得 101）改用全名，
 * 否则节点结果分不清是哪台机器
 * @param names - 各服务器的名称（按分组顺序）
 * @returns 名称 → 展示用的短名
 */
const resolveLabels = (names: readonly string[]): Map<string, string> => {
  const shortCounts = new Map<string, number>();
  for (const name of names) {
    const short = shortServerLabel(name);
    shortCounts.set(short, (shortCounts.get(short) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const name of names) {
    const short = shortServerLabel(name);
    labels.set(name, (shortCounts.get(short) ?? 0) > 1 ? name : short);
  }
  return labels;
};

/**
 * 把节点结果转成展示视图
 * @param node - 节点结果
 * @param serverLabel - 服务器的展示名（短名或全名）
 * @returns 展示视图
 */
const toNodeView = (node: NodeResult, serverLabel: string): LedgerNodeView => ({
  serverId: node.process.serverId,
  serverName: node.process.serverName,
  serverLabel,
  pid: node.process.pid,
  status: node.status,
  statusText: nodeStatusText(node.status),
  tone: nodeStatusTone(node.status),
  classLoaderHash: node.classLoaderHash,
  message: node.message,
});

/**
 * 按服务器分组节点结果，服务器的顺序按首次出现的先后（与执行顺序一致）
 * @param nodes - 节点结果
 * @returns 每台服务器一组
 */
export const groupNodesByServer = (nodes: readonly NodeResult[]): LedgerServerView[] => {
  const groups = new Map<string, { name: string; nodes: NodeResult[] }>();
  for (const node of nodes) {
    const existing = groups.get(node.process.serverId);
    if (existing === undefined) {
      groups.set(node.process.serverId, { name: node.process.serverName, nodes: [node] });
      continue;
    }
    existing.nodes.push(node);
  }
  const entries = [...groups.entries()];
  const labels = resolveLabels(entries.map(([, group]) => group.name));
  return entries.map(([serverId, group]) => {
    const serverLabel = labels.get(group.name) ?? group.name;
    return {
      serverId,
      serverName: group.name,
      serverLabel,
      nodes: group.nodes.map((node) => toNodeView(node, serverLabel)),
    };
  });
};

/**
 * 台账里记的差异的展示视图：按类分节，节内按服务器列出
 *
 * 服务器名用节点结果那套短名：同一台机器在两行里显示成两个名字会让人以为是两台。
 * 节点结果里没有这台服务器时（取到了差异但那个节点没执行）按短名规则自己算一个。
 * @param record - 台账记录
 * @param labels - 节点结果那行用的「服务器全名 → 短名」
 * @returns 按类的差异分节
 */
const buildDiffClassViews = (
  record: LedgerRecord,
  labels: Map<string, string>,
): LedgerDiffClassView[] =>
  groupLedgerDiffsByClass(record.diffs).map((section) => ({
    className: section.className,
    servers: section.diffs.map((diff) => ({
      serverLabel: labels.get(diff.serverName) ?? shortServerLabel(diff.serverName),
      pid: diff.pid,
      error: diff.error,
      lines: diff.lines,
      added: diff.lines.filter((line) => line.change === 'add').length,
      removed: diff.lines.filter((line) => line.change === 'del').length,
    })),
  }));

/**
 * 把一条记录转成展示视图（界面上每一行记录都用它）
 * @param record - 台账记录
 * @returns 展示视图
 */
export const buildRecordView = (record: LedgerRecord): LedgerRecordView => {
  const counts = countNodeStatuses(record.nodes);
  const servers = groupNodesByServer(record.nodes);
  // 差异里的服务器名沿用节点结果那套短名，两处显示一致
  const labels = new Map(servers.map((server) => [server.serverName, server.serverLabel]));
  const diffClasses = buildDiffClassViews(record, labels);
  let diffAdded = 0;
  let diffRemoved = 0;
  for (const section of diffClasses) {
    for (const server of section.servers) {
      diffAdded += server.added;
      diffRemoved += server.removed;
    }
  }
  return {
    record,
    timeText: formatRecordTime(record.at),
    durationText: formatDuration(record.durationMs),
    classCountText: formatClassCount(record.classFiles.length),
    servers,
    successText: formatSuccess(counts),
    aborted: isAbortedRun(counts),
    diffClasses,
    diffAdded,
    diffRemoved,
  };
};
