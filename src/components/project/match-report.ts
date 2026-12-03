/**
 * @file 项目页「测试匹配」的纯函数：按进程特征筛选进程、校验属主、生成给界面显示的报告
 *
 * 匹配规则复用骨架的 src/core/process-match.ts（排除 Arthas 自身进程、对完整命令行做正则匹配），
 * 这里只负责把结果整理成界面要的形状，并把「特征非法」「属主不对」这类问题变成可读的原因而不是异常。
 *
 * 报告要记下「测试时用的进程特征」：用户改了特征或改了勾选的服务器之后，
 * 上一条结论就不能再当依据（见 isMatchRecordStale）。
 */
import type { ProbeProcess, ProbeResult } from '../../types/probe';
import type { ServerConfig } from '../../types/config';
import { matchProcesses, ownerBlockReason } from '../../core/process-match';
import { effectiveUserOf } from '../../core/server-identity';

/** 一台服务器的匹配状态 */
export type MatchStatus =
  /** 匹配到了目标进程，且至少有一个能 attach */
  | 'matched'
  /** 匹配到了目标进程，但一个都 attach 不了（登录用户既不是 root 也不是属主） */
  | 'blocked'
  /** 探测成功但一个进程都没匹配上：多半是进程特征写错了 */
  | 'unmatched'
  /** 探测失败，或进程特征不是合法正则 */
  | 'failed';

/** 匹配上了、但这个进程 attach 不了 */
export interface AttachBlockedProcess {
  /** 匹配到的进程 */
  readonly proc: ProbeProcess;
  /** attach 不了的原因（与热更页执行前的拦截口径一致） */
  readonly reason: string;
}

/** 某台服务器的匹配报告 */
export interface ServerMatchReport {
  /** 服务器 id */
  readonly serverId: string;
  /** 服务器名称 */
  readonly serverName: string;
  /** 匹配状态 */
  readonly status: MatchStatus;
  /** 失败原因；status 为 failed 时才有内容 */
  readonly error: string;
  /** 测试时用的进程特征 */
  readonly pattern: string;
  /** 匹配到的进程（全部） */
  readonly matched: readonly ProbeProcess[];
  /** 其中 attach 得了的进程 */
  readonly attachable: readonly ProbeProcess[];
  /** 其中 attach 不了的进程与原因 */
  readonly blocked: readonly AttachBlockedProcess[];
  /** 该机探测到的全部 java 进程：没匹配上时列出来，帮用户修正特征 */
  readonly javaProcesses: readonly ProbeProcess[];
}

/** 按特征筛选进程的结果 */
export type MatchOutcome =
  | { readonly ok: true; readonly matched: readonly ProbeProcess[] }
  | { readonly ok: false; readonly error: string };

/**
 * 按进程特征筛选进程：特征为空或不是合法正则时给出原因，不抛异常
 * @param processes - 该机探测到的 java 进程
 * @param pattern - 进程特征（对完整命令行做正则匹配）
 * @returns 匹配到的进程，或失败原因
 */
export const matchByPattern = (processes: readonly ProbeProcess[], pattern: string): MatchOutcome => {
  const trimmed = pattern.trim();
  if (trimmed === '') return { ok: false, error: '进程特征不能为空' };
  try {
    return { ok: true, matched: matchProcesses(processes, trimmed) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

/**
 * 生成某台服务器的匹配报告
 *
 * 属主口径与热更页执行前的拦截一致（core/process-match.ts 的 ownerBlockReason）：
 * 实际执行命令的用户既不是 root、也不是进程属主时 attach 不了，这种进程匹配上了也要标出来，
 * 否则用户会以为这条绑定可以直接用。
 * @param server - 服务器（要 id、name 与登录用户名 username）
 * @param result - 探测结果
 * @param pattern - 进程特征
 * @returns 匹配报告
 */
export const buildServerMatchReport = (
  server: Pick<ServerConfig, 'id' | 'name' | 'username'> & { readonly startText?: string },
  result: ProbeResult,
  pattern: string,
): ServerMatchReport => {
  const base = { serverId: server.id, serverName: server.name, pattern: pattern.trim() };
  if (!result.ok) {
    return {
      ...base,
      status: 'failed',
      error: result.error,
      matched: [],
      attachable: [],
      blocked: [],
      javaProcesses: [],
    };
  }
  const outcome = matchByPattern(result.processes, pattern);
  if (!outcome.ok) {
    // 特征非法：探测本身是通的，把该机的 java 进程一并带出来，用户能照着改特征
    return {
      ...base,
      status: 'failed',
      error: outcome.error,
      matched: [],
      attachable: [],
      blocked: [],
      javaProcesses: result.processes,
    };
  }
  const blocked: AttachBlockedProcess[] = outcome.matched.flatMap((proc) => {
    // 按「实际执行命令的用户」判断：切换了执行身份的话不是 root，只能 attach 自己的进程
    const reason = ownerBlockReason(effectiveUserOf(server.username, server.startText), proc);
    return reason === null ? [] : [{ proc, reason }];
  });
  const blockedPids = new Set(blocked.map((item) => item.proc.pid));
  const attachable = outcome.matched.filter((proc) => !blockedPids.has(proc.pid));
  const status: MatchStatus =
    outcome.matched.length === 0 ? 'unmatched' : attachable.length === 0 ? 'blocked' : 'matched';
  return {
    ...base,
    status,
    error: '',
    matched: outcome.matched,
    attachable,
    blocked,
    javaProcesses: result.processes,
  };
};

/** 一行的匹配记录：测试时用的特征、当时勾选的服务器、各服务器的结论 */
export interface ModuleMatchRecord {
  /** 测试时的进程特征 */
  readonly pattern: string;
  /** 测试时勾选的服务器 */
  readonly serverIds: readonly string[];
  /** 各服务器的结论 */
  readonly reports: readonly ServerMatchReport[];
}

/**
 * 结论是否已经过期：改了进程特征或改了勾选的服务器，上一次的结论就不能再当依据
 * @param record - 上一次的匹配记录
 * @param pattern - 现在的进程特征
 * @param serverIds - 现在勾选的服务器
 * @returns 过期返回 true
 */
export const isMatchRecordStale = (
  record: ModuleMatchRecord,
  pattern: string,
  serverIds: readonly string[],
): boolean => {
  if (record.pattern !== pattern.trim()) return true;
  if (record.serverIds.length !== serverIds.length) return true;
  const tested = new Set(record.serverIds);
  return serverIds.some((serverId) => !tested.has(serverId));
};
