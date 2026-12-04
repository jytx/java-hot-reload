/**
 * @file Arthas 页的服务器探测（页签专属）：探测结果、失败原因、并发上限
 *
 * 探测走 useProbe 的缓存：同一台服务器在 60 秒内不会被重复连接（实施约定 §3.2）。
 * 这里另外做两件事：
 * 1. 一次最多开 PROBE_CONCURRENCY 条连接：服务器多时不把所有机器同时连一遍；
 * 2. 记住每台服务器的探测结果与失败原因：界面必须能区分「没装 Arthas」与「连不上」——
 *    两者说成同一句话，误判就会把库装到一台根本没连上的机器上。
 */
import { computed, ref, type Ref } from 'vue';
import type { ServerConfig } from '../../types/config';
import type { ServerEnvInfo } from '../../types/probe';
import { useConfig } from '../../composables/useConfig';
import { useProbe, type ProbeStore } from '../../composables/useProbe';
import type { ServerArthasState } from './arthas-format';

/** 同时最多探测几台服务器：一次开 N 条 SSH 连接会把服务器打满 */
export const PROBE_CONCURRENCY = 3;

/** 探测一台服务器的结果 */
interface ProbeOutcome {
  readonly serverId: string;
  readonly ok: boolean;
  readonly error: string;
  readonly env: ServerEnvInfo | null;
}

/**
 * 探测一台服务器：连不上、凭据错都归到失败里，不抛异常
 * @param store - 探测缓存
 * @param server - 要探测的服务器
 * @param force - true 表示强制重新探测（绕过 60 秒缓存）
 * @returns 探测结果
 */
const probeOne = async (
  store: ProbeStore,
  server: ServerConfig,
  force: boolean,
): Promise<ProbeOutcome> => {
  try {
    const result = force ? await store.reprobe(server) : await store.probe(server);
    if (result.ok) return { serverId: server.id, ok: true, error: '', env: result.env };
    return { serverId: server.id, ok: false, error: result.error, env: null };
  } catch (err) {
    return {
      serverId: server.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      env: null,
    };
  }
};

/** useArthasProbe() 返回的探测能力 */
export interface ArthasProbe {
  /** 正在探测 */
  readonly probing: Ref<boolean>;
  /** 各服务器的现状：已装版本、boot jar 大版本、探测失败的原因 */
  readonly states: Ref<ServerArthasState[]>;
  /**
   * 探测所有服务器，拿到各自已装的 Arthas 版本与 boot jar 的大版本
   * @param force - true 表示强制重新探测（绕过 60 秒缓存），false 表示读缓存
   * @returns 探测结束
   */
  probeServers(force: boolean): Promise<void>;
}

/**
 * useArthasProbe() 返回的探测能力（模块内单例，页面各处共用同一份状态）
 * @returns 探测能力
 */
export const useArthasProbe = (): ArthasProbe => {
  const { servers } = useConfig();
  /** 各服务器的探测结果：serverId → 环境信息 */
  const envs = ref<Record<string, ServerEnvInfo>>({});
  /** 各服务器的探测状态：serverId → 成功与否、失败原因 */
  const probeStates = ref<Record<string, { readonly ok: boolean; readonly error: string }>>({});
  /** 正在探测 */
  const probing = ref(false);

  const probeServers = async (force: boolean): Promise<void> => {
    // 已经在探了就不再发起一轮：防止「重新探测」被连点
    if (probing.value) return;
    probing.value = true;
    try {
      const store = useProbe();
      const list = [...servers.value];
      for (let index = 0; index < list.length; index += PROBE_CONCURRENCY) {
        const chunk = list.slice(index, index + PROBE_CONCURRENCY);
        const outcomes = await Promise.all(chunk.map((server) => probeOne(store, server, force)));
        const states = { ...probeStates.value };
        const nextEnvs = { ...envs.value };
        for (const outcome of outcomes) {
          states[outcome.serverId] = { ok: outcome.ok, error: outcome.error };
          if (outcome.env !== null) nextEnvs[outcome.serverId] = outcome.env;
        }
        probeStates.value = states;
        envs.value = nextEnvs;
      }
    } finally {
      probing.value = false;
    }
  };

  const states = computed<ServerArthasState[]>(() =>
    servers.value.map((server) => {
      const state = probeStates.value[server.id];
      const env = envs.value[server.id];
      // 探测失败与「还没探测到」都要说清楚：不能当成「没装 Arthas」
      const probeNote =
        state === undefined
          ? '还没探测到（正在探测），推送时以服务器实际状态为准'
          : state.ok
            ? null
            : `探测失败：${state.error}，推送时以服务器实际状态为准`;
      return {
        serverId: server.id,
        serverName: server.name,
        compareBeforeApply: server.compareBeforeApply,
        installedVersions: env?.arthasVersions ?? [],
        bootJarMajorVersion: env?.bootJarMajorVersion ?? null,
        bootJarExists: env?.bootJarExists ?? false,
        probeNote,
      };
    }),
  );

  return { probing, states, probeServers };
};
