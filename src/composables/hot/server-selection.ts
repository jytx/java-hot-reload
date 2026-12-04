/**
 * @file 热更新页的服务器选择与探测（组合式函数）：勾选哪台才探测哪台
 *
 * 选完文件只把模块绑定的服务器列出来 —— 那是本地配置，列出来不费时间；
 * 用户勾选哪台才探测哪台：多数时候只想动生产那几台，没必要每回都把所有机器连一遍。
 *
 * 从 useHotRun.probe.ts 拆出来：那边管「认出项目与模块、文件列表的增删」，
 * 这边管「勾选与探测」，拆开后两个文件都在 300 行以内。
 * composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { ProbeResult } from '../../types/probe';
import type { ServerConfig } from '../../types/config';
import { useConfig } from '../useConfig';
import { useProbe } from '../useProbe';
import { bindingKeyOf } from '../../core/java/path';
import { isLockedPhase, resetProbeStateOf, type HotState } from '../../components/hot/hot-rules';
import { mergeProbeOutcomes, type ServerOutcome } from './probe-outcome';

/** 服务器选择与探测的动作 */
export interface ServerSelection {
  /** 模块绑定的服务器（本地配置，按绑定顺序） */
  boundServers(): readonly ServerConfig[];
  /** 探测指定的服务器，并按进程特征筛出目标节点 */
  probeServers(
    serverIds: readonly string[],
    probeOne: (server: ServerConfig) => Promise<ProbeResult>,
  ): Promise<void>;
  /** 勾选 / 取消勾选某台服务器：勾上就探测它 */
  toggleServer(serverId: string): Promise<void>;
  /** 勾选全部绑定的服务器并逐台探测 */
  selectAll(): Promise<void>;
  /** 取消勾选全部服务器 */
  selectNone(): void;
}

/** 创建服务器选择与探测的动作 */
export const createServerSelection = (state: HotState): ServerSelection => {
  /** 探测、编译、确认、执行期间不允许改勾选或重探测 */
  const isLocked = (): boolean => isLockedPhase(state.phase.value);

  /** 模块绑定的服务器（本地配置里的，按绑定顺序） */
  const boundServers = (): readonly ServerConfig[] => {
    const binding = state.target.value.module;
    if (binding === null) return [];
    const config = useConfig();
    return binding.serverIds
      .map((id) => config.servers.value.find((item) => item.id === id))
      .filter((item): item is ServerConfig => item !== undefined);
  };

  /** 某台服务器有没有探测过 */
  const isProbed = (serverId: string): boolean =>
    state.probes.value.some((probe) => probe.serverId === serverId);

  /** 探测指定的服务器，并按进程特征筛出目标节点 */
  const probeServers = async (
    serverIds: readonly string[],
    probeOne: (server: ServerConfig) => Promise<ProbeResult>,
  ): Promise<void> => {
    if (isLocked()) return;
    const binding = state.target.value.module;
    if (binding === null) return;
    const servers = boundServers().filter((server) => serverIds.includes(server.id));
    if (servers.length === 0) {
      state.phase.value = 'ready';
      return;
    }
    // 重新探测意味着上一轮结论作废，先清掉结果条与节点状态，避免新旧信息并存。
    // 这次没探的服务器（用户还没勾的）保留它的旧结果与节点
    const keptProbes = state.probes.value.filter((probe) => !serverIds.includes(probe.serverId));
    const keptNodes = state.nodes.value.filter((node) => !serverIds.includes(node.target.serverId));
    resetProbeStateOf(state);
    state.phase.value = 'probing';
    const outcomes: ServerOutcome[] = await Promise.all(
      servers.map(async (server) => {
        try {
          return { server, result: await probeOne(server) };
        } catch (err) {
          const failed: ProbeResult = { ok: false, error: (err as Error).message };
          return { server, result: failed };
        }
      }),
    );
    const merged = mergeProbeOutcomes(outcomes, binding.processPattern);
    const probed = new Set(servers.map((server) => server.id));
    state.probes.value = [
      ...keptProbes.filter((probe) => !probed.has(probe.serverId)),
      ...merged.probes,
    ];
    state.nodes.value = [
      ...keptNodes.filter((node) => !probed.has(node.target.serverId)),
      ...merged.nodes,
    ];
    state.phase.value = 'ready';
    state.probedBindingKey.value = bindingKeyOf(state.target.value);
  };

  /**
   * 勾选 / 取消勾选某台服务器
   *
   * 勾上：纳入本次热更，并探测它（还没探过才探）；取消：这台机器的节点不再勾选，
   * 探测结果留着 —— 取消勾选不等于不关心这台机器，可能一会儿又要勾回来。
   * @param serverId - 服务器 id
   */
  const toggleServer = async (serverId: string): Promise<void> => {
    if (isLocked()) return;
    const selected = state.selectedServerIds.value.includes(serverId);
    if (selected) {
      state.selectedServerIds.value = state.selectedServerIds.value.filter((id) => id !== serverId);
      for (const node of state.nodes.value) {
        if (node.target.serverId === serverId) node.selected = false;
      }
      return;
    }
    state.selectedServerIds.value = [...state.selectedServerIds.value, serverId];
    if (!isProbed(serverId)) await probeServers([serverId], (server) => useProbe().probe(server));
    else {
      // 已经探过了：把它的节点重新勾上（取消勾选时被清掉了）
      for (const node of state.nodes.value) {
        if (node.target.serverId === serverId) node.selected = true;
      }
    }
  };

  /** 勾选全部绑定的服务器并逐台探测 */
  const selectAll = async (): Promise<void> => {
    if (isLocked()) return;
    const servers = boundServers();
    if (servers.length === 0) {
      state.moduleNotice.value = '模块没有绑定任何服务器，请到「项目」页选择部署服务器';
      return;
    }
    state.selectedServerIds.value = servers.map((server) => server.id);
    const fresh = servers.filter((server) => !isProbed(server.id)).map((server) => server.id);
    await probeServers(fresh, (server) => useProbe().probe(server));
  };

  /** 取消勾选全部服务器 */
  const selectNone = (): void => {
    if (isLocked()) return;
    state.selectedServerIds.value = [];
    for (const node of state.nodes.value) node.selected = false;
  };

  return { boundServers, probeServers, toggleServer, selectAll, selectNone };
};
