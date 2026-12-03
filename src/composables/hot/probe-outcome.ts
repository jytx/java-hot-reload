/**
 * @file 探测结果归并（纯函数）：把各服务器的探测结果按模块的进程特征筛成目标节点
 *
 * 从 useHotRun.probe.ts 拆出：这一段只做数据整理，不碰状态、不读时钟，单独成文件便于单测，
 * 也让探测流程保持在 300 行以内。composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { ProbeProcess, ProbeResult, ServerEnvInfo } from '../../types/probe';
import type { ServerConfig } from '../../types/config';
import { matchProcesses, toTargetProcess } from '../../core/process-match';
import type { HotNode, ServerProbe } from '../../components/hot/hot-rules';

/** 一台服务器的探测结果与它对应的服务器配置 */
export interface ServerOutcome {
  readonly server: ServerConfig;
  readonly result: ProbeResult;
}

/** 归并结果：各服务器的探测状态（界面逐台展示）与筛出来的目标节点（默认全选） */
export interface ProbeOutcome {
  readonly probes: ServerProbe[];
  readonly nodes: HotNode[];
}

/**
 * 造一条「探测失败」的展示结果
 * @param server - 服务器
 * @param error - 失败原因
 * @param env - 探测成功拿到、但筛进程时失败的情况下的远端环境；探测本身失败时为 null
 * @param processes - 同上；探测本身失败时为空数组
 * @returns 探测结果
 */
const failedProbe = (
  server: ServerConfig,
  error: string,
  env: ServerEnvInfo | null,
  processes: readonly ProbeProcess[],
): ServerProbe => ({ serverId: server.id, status: 'error', error, env, processes });

/**
 * 归并各服务器的探测结果：连不上的标为 error；连上了的按进程特征筛出目标节点。
 * 进程特征不合法（正则编译失败）时整台服务器标为 error，原因就是正则的错误信息。
 * @param outcomes - 各服务器的探测结果
 * @param processPattern - 模块绑定的进程特征
 * @returns 各服务器的探测状态与目标节点（顺序与传入的服务器一致）
 */
export const mergeProbeOutcomes = (
  outcomes: readonly ServerOutcome[],
  processPattern: string,
): ProbeOutcome => {
  const probes: ServerProbe[] = [];
  const nodes: HotNode[] = [];
  for (const { server, result } of outcomes) {
    if (!result.ok) {
      probes.push(failedProbe(server, result.error, null, []));
      continue;
    }
    let matched: ProbeProcess[];
    try {
      matched = matchProcesses(result.processes, processPattern);
    } catch (err) {
      probes.push(failedProbe(server, (err as Error).message, result.env, result.processes));
      continue;
    }
    probes.push({
      serverId: server.id,
      status: 'ok',
      error: null,
      env: result.env,
      processes: result.processes,
    });
    for (const proc of matched) {
      nodes.push({
        target: toTargetProcess(server.id, server.name, proc),
        selected: true,
        status: 'pending',
        classLoaderHash: null,
        message: '',
      });
    }
  }
  return { probes, nodes };
};
