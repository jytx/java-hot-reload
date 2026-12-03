/**
 * @file 服务器页的动作编排（组合式函数）：探测、保存、删除
 *
 * 探测一律走 useServerProbe 的共享缓存：界面上的「探测」按钮用 probe（60 秒内同一份配置不重复连服务器），
 * 「重新探测」用 reprobe（强制再连一次）。改完服务器配置要把该服务器的缓存作废，
 * 否则界面上显示的还是旧配置探测出来的结果。
 *
 * 这里保存的 mirrors 只是给界面渲染用的镜像：真正的缓存只有 useProbe 里那一份，
 * 镜像不参与「要不要探测」的判断，所以不会造成同一台服务器被连两次。
 * 但镜像的内容必须跟着共享缓存走：缓存是唯一真源（别的页面探过的结果，这里也要显示出来）。
 *
 * 状态放在模块级（与 useConfig / useNav / useProbe 同一套约定）：任何页面调用拿到的都是同一份。
 */
import { ref, type Ref } from 'vue';
import type { ServerConfig } from '../../types/config';
import type { ProbeSnapshot } from '../../composables/useProbe';
import { useConfig } from '../../composables/useConfig';
import { useServerProbe } from './useServerProbe';
import { fingerprintOf, probeAffectingChanged, withoutServerBinding } from './server-view';

/** 探测方式：cached 走缓存（60 秒内不重复探测），force 强制重新探测 */
export type ProbeMode = 'cached' | 'force';

/** 一台服务器的探测展示数据 */
export interface ProbeMirror {
  /** 探测快照 */
  readonly snapshot: ProbeSnapshot;
  /**
   * 探测时用的配置指纹。
   * 共享缓存按 serverId 取值、不比对指纹，主机改了以后缓存里还留着旧机器的结果；
   * 靠这个指纹把「这份结果属于哪份配置」标出来，界面才不会拿旧机器的版本说事。
   */
  readonly fingerprint: string;
}

/** 服务器页的动作能力 */
export interface ServerActionStore {
  /** 各服务器最近一次探测的结果（界面展示用） */
  readonly mirrors: Ref<Record<string, ProbeMirror>>;
  /** 各服务器当前是否正在探测 */
  readonly probing: Ref<Record<string, boolean>>;
  /** 各服务器最近一次探测的错误信息（空串表示没有错误） */
  readonly errors: Ref<Record<string, string>>;
  /**
   * 探测某台服务器：同一台服务器已经在探测中时直接返回，不会并发发两次请求
   * @param server - 服务器配置
   * @param mode - 探测方式
   */
  probeServer(server: ServerConfig, mode: ProbeMode): Promise<void>;
  /** 把共享缓存里已有的探测结果同步到展示镜像：别的页面探过的服务器这里也能显示 */
  syncFromCache(): void;
  /**
   * 保存（新增或更新）一台服务器：落库并作废它的探测缓存
   * @param config - 服务器配置
   */
  saveServer(config: ServerConfig): void;
  /**
   * 删除一台服务器：落库、清掉它在模块绑定里的引用，并作废它的探测缓存
   * @param serverId - 服务器 id
   */
  removeServer(serverId: string): void;
}

/**
 * 去掉记录里的某个键（不改原对象，返回新对象）
 * @param record - 原记录
 * @param key - 要去掉的键
 * @returns 不含该键的新记录
 */
const omitKey = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const next: Record<string, T> = {};
  for (const [name, value] of Object.entries(record)) {
    if (name !== key) next[name] = value;
  }
  return next;
};

/** 各服务器最近一次探测的结果（展示镜像） */
const mirrors = ref<Record<string, ProbeMirror>>({});
/** 各服务器当前是否正在探测 */
const probing = ref<Record<string, boolean>>({});
/** 各服务器最近一次探测的错误信息 */
const errors = ref<Record<string, string>>({});

export const useServerActions = (): ServerActionStore => {
  const { servers, projects, saveServers, saveProjects } = useConfig();
  const probeStore = useServerProbe();

  const probeServer = async (server: ServerConfig, mode: ProbeMode): Promise<void> => {
    // 同一台服务器已经在探测中：直接返回，不并发发第二次请求。
    // reprobe 每次都会先删缓存再连一次，本身没有并发去重，这里自己挡一下
    if (probing.value[server.id] === true) return;
    probing.value = { ...probing.value, [server.id]: true };
    errors.value = omitKey(errors.value, server.id);
    // 探测前先看共享缓存里有没有新鲜结果：没有的话这次一定是真的连了服务器
    const cachedBefore = probeStore.snapshotOf(server.id);
    try {
      const result = mode === 'force' ? await probeStore.reprobe(server) : await probeStore.probe(server);
      if (!result.ok) {
        errors.value = { ...errors.value, [server.id]: result.error };
        // 探测失败：旧结果不再作数。连不上了还挂着绿色的「Arthas 3.7.3 已就绪」，界面自相矛盾
        mirrors.value = omitKey(mirrors.value, server.id);
        return;
      }
      const snapshot = probeStore.snapshotOf(server.id) ?? {
        serverId: server.id,
        processes: result.processes,
        env: result.env,
        at: Date.now(),
      };
      // 「上次探测」要写真实的探测时刻：命中缓存时并没有真的连服务器，不能把时间刷新成点击时刻
      const realProbe = mode === 'force' || cachedBefore === null;
      const known = mirrors.value[server.id];
      const at = realProbe ? Date.now() : (known?.snapshot.at ?? snapshot.at);
      mirrors.value = {
        ...mirrors.value,
        [server.id]: { snapshot: { ...snapshot, at }, fingerprint: fingerprintOf(server) },
      };
    } catch (err) {
      errors.value = { ...errors.value, [server.id]: err instanceof Error ? err.message : String(err) };
      mirrors.value = omitKey(mirrors.value, server.id);
    } finally {
      probing.value = { ...probing.value, [server.id]: false };
    }
  };

  const syncFromCache = (): void => {
    const next: Record<string, ProbeMirror> = {};
    for (const server of servers.value) {
      const cached = probeStore.snapshotOf(server.id);
      const known = mirrors.value[server.id];
      if (cached === null) {
        // 共享缓存里没有新鲜结果（过期或已作废）：已有的展示结果先留着，界面显示「上次探测 …」
        if (known !== undefined) next[server.id] = known;
        continue;
      }
      // 共享缓存是唯一真源：内容以它为准（别的页面探过的结果这里也要跟上），
      // 只有「内容没变」时才沿用我记录的真实探测时刻
      const sameContent =
        known !== undefined && known.snapshot.env === cached.env && known.snapshot.processes === cached.processes;
      next[server.id] = {
        snapshot: sameContent ? known.snapshot : cached,
        fingerprint: fingerprintOf(server),
      };
    }
    mirrors.value = next;
  };

  const saveServer = (config: ServerConfig): void => {
    const index = servers.value.findIndex((item) => item.id === config.id);
    const previous = index >= 0 ? servers.value[index] : undefined;
    const next =
      index >= 0
        ? servers.value.map((item, position) => (position === index ? config : item))
        : [...servers.value, config];
    saveServers(next);
    // 只改了不影响探测结果的字段（比如名字）时，探测结果照旧可用；
    // 改了主机、端口、java 路径这类字段，旧结果就是过期的，要作废并清掉展示
    if (previous === undefined || probeAffectingChanged(previous, config)) {
      probeStore.invalidate(config.id);
      mirrors.value = omitKey(mirrors.value, config.id);
    }
    errors.value = omitKey(errors.value, config.id);
  };

  const removeServer = (serverId: string): void => {
    // 先清模块绑定再删服务器：绑定先落库，服务器那一步万一失败也不会留下指向已删机器的悬空绑定
    saveProjects(withoutServerBinding(projects.value, serverId));
    saveServers(servers.value.filter((item) => item.id !== serverId));
    probeStore.invalidate(serverId);
    mirrors.value = omitKey(mirrors.value, serverId);
    errors.value = omitKey(errors.value, serverId);
  };

  return { mirrors, probing, errors, probeServer, syncFromCache, saveServer, removeServer };
};
