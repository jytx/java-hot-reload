/**
 * @file 热更新页「识别与探测」的核心：维护文件列表 → 认出项目与模块 → 探测目标节点
 *
 * 用户选文件的各个入口（对话框 / 拖拽 / 粘贴 / 进入插件时自动填入 / 重新探测）在同目录 hot/probe-entries.ts，
 * 它们都落到这里的核心能力上。状态由 useHotRun.ts 创建后传进来（工厂函数），本模块不持有自己的状态。
 * 文件列表的合并规则在同目录 hot/file-merge.ts（纯函数），节点勾选在 hot/node-selection.ts，
 * 单个路径的识别规则在 core/java/path.ts 的 identifyTarget。
 *
 * 文件列表是追加式的：拖拽、粘贴、对话框多选都是往列表里加；剪贴板自动填入与恢复上次选择
 * 是「切到这几个文件」，替换整个列表。全部文件必须属于同一个模块（目标节点按模块探测）。
 */
import type { ProbeResult } from '../types/probe';
import type { ServerConfig } from '../types/config';
import { fileExists, readClipboard } from '../services/hot-client';
import { useConfig } from './useConfig';
import { useProbe } from './useProbe';
import { useToast } from './useToast';
import { bindingKeyOf } from '../core/java/path';
import {
  EMPTY_HOT_TARGET,
  isLockedPhase,
  resetRunStateOf,
  type HotFile,
  type HotState,
  type HotTarget,
} from '../components/hot/hot-rules';
import { mergeProbeOutcomes, type ServerOutcome } from './hot/probe-outcome';
import { linesOf, moduleNoticeOf, planFileMerge, removeFileOf, rejectionNoticeOf, type RejectedFile } from './hot/file-merge';

/** 按当前项目配置重新识别的结果 */
export interface TargetSync {
  /** 当前文件列表不合法、项目被删了，或模块没有绑定：这份选择不能执行 */
  readonly invalid: boolean;
  /** 页面上的节点列表已经对不上当前的项目配置（需要重新探测，或已被清空） */
  readonly stale: boolean;
}

/** 执行流程需要的识别能力：执行前按当前项目配置重新识别，绑定变了就重新探测 */
export interface TargetSource {
  /** 按当前项目配置重新识别已选的全部文件 */
  syncTarget(): Promise<TargetSync>;
  /** 用探测缓存探测模块绑定的全部服务器（绑定变了之后由执行流程触发，不强制重连） */
  probeBound(): Promise<void>;
}

/** 读到的剪贴板路径 */
export interface ClipboardPaths {
  /** 剪贴板内容与上次读到的不一样（说明用户复制了新路径） */
  readonly changed: boolean;
  /** 按行拆开的路径 */
  readonly paths: readonly string[];
}

/** 识别与探测的核心能力：入口动作（hot/probe-entries.ts）都建立在它上面 */
export interface ProbeCore extends TargetSource {
  /** 是否处于锁定阶段（探测、编译、确认、执行期间不允许换文件或重探测） */
  isLocked(): boolean;
  /** 探测模块绑定的全部服务器，并按进程特征筛出目标节点 */
  probeServers(probeOne: (server: ServerConfig) => Promise<ProbeResult>): Promise<void>;
  /** 写入新的文件列表并探测目标节点 */
  applyFileSet(files: readonly HotFile[], target: HotTarget, rejected: readonly RejectedFile[]): Promise<void>;
  /** 把一批路径并入文件列表并探测目标节点 */
  acceptFiles(base: readonly HotFile[], incoming: readonly string[]): Promise<void>;
  /** 用一批路径替换整个文件列表（剪贴板自动填入、恢复上次选择） */
  replaceWith(paths: readonly string[]): Promise<void>;
  /** 把一批路径追加进文件列表（拖拽、粘贴、对话框多选） */
  appendTo(paths: readonly string[]): Promise<void>;
  /** 从列表里移除一个文件 */
  removeFile(path: string): Promise<void>;
  /** 读剪贴板里的路径 */
  clipboardPaths(): ClipboardPaths;
  /** 清掉模块级的记忆（上次读到的剪贴板、节点列表对应的绑定）：测试之间隔离用 */
  forget(): void;
}

/** 创建识别与探测的核心能力 */
export const createProbeCore = (state: HotState): ProbeCore => {
  /** 上次读到的剪贴板内容：只有它变了才说明用户复制了新路径 */
  let lastClipboard = '';
  /** 页面上的节点列表是按哪一份绑定探测出来的 */
  let probedBindingKey = '';

  /** 探测、编译、确认、执行期间不允许换文件或重探测 */
  const isLocked = (): boolean => isLockedPhase(state.phase.value);

  /** 探测模块绑定的全部服务器，并按进程特征筛出目标节点 */
  const probeServers = async (
    probeOne: (server: ServerConfig) => Promise<ProbeResult>,
  ): Promise<void> => {
    if (isLocked()) return;
    const binding = state.target.value.module;
    if (binding === null) return;
    // 重新探测意味着上一轮结论作废，先清掉结果条与节点状态，避免新旧信息并存
    resetRunStateOf(state);
    const config = useConfig();
    const servers = binding.serverIds
      .map((id) => config.servers.value.find((item) => item.id === id))
      .filter((item): item is ServerConfig => item !== undefined);
    if (servers.length === 0) {
      state.moduleNotice.value = `模块「${binding.moduleDir}」没有绑定任何服务器，请到「项目」页选择部署服务器`;
      state.phase.value = 'ready';
      return;
    }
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
    state.probes.value = merged.probes;
    state.nodes.value = merged.nodes;
    state.phase.value = 'ready';
    probedBindingKey = bindingKeyOf(state.target.value);
  };

  /**
   * 写入新的文件列表并探测目标节点
   * @param files - 新的文件列表
   * @param target - 文件列表共同归属的项目与模块
   * @param rejected - 没能加入的文件（列表为空时第一个原因显示成红字）
   */
  const applyFileSet = async (files: readonly HotFile[], target: HotTarget, rejected: readonly RejectedFile[]): Promise<void> => {
    state.files.value = [...files];
    state.target.value = files.length === 0 ? EMPTY_HOT_TARGET : target;
    state.fileError.value = files.length === 0 ? (rejected[0]?.reason ?? '') : '';
    state.moduleNotice.value = moduleNoticeOf(target, files.length > 0);
    resetRunStateOf(state);
    probedBindingKey = '';
    const paths = files.map((file) => file.path);
    try {
      // 列表清空时把「上次选择」也清掉，下次进入插件不再恢复
      useConfig().saveLastFiles(paths);
    } catch (err) {
      state.logs.value.push({
        time: Date.now(),
        level: 'warn',
        text: `上次选择的文件没能保存：${(err as Error).message}`,
      });
    }
    if (target.module === null || files.length === 0) return;
    await probeServers((server) => useProbe().probe(server));
  };

  /**
   * 把一批路径并入文件列表并探测目标节点
   * @param base - 并入之前的文件列表（替换整个列表时传空数组）
   * @param incoming - 新的路径
   */
  const acceptFiles = async (base: readonly HotFile[], incoming: readonly string[]): Promise<void> => {
    if (isLocked()) {
      useToast().show('正在探测或执行热更新，请完成或中止后再更换文件');
      return;
    }
    const plan = planFileMerge(base, state.target.value, incoming, useConfig().projects.value);
    // 文件在不在只查本次新加入的：原有的加入时查过
    const known = new Set(base.map((file) => file.path));
    const fresh = plan.files.filter((file) => !known.has(file.path));
    const exists = await Promise.all(fresh.map((file) => fileExists(file.path)));
    const present = new Set(fresh.filter((_, index) => exists[index]).map((file) => file.path));
    const files = plan.files.filter((file) => known.has(file.path) || present.has(file.path));
    const rejected: RejectedFile[] = [
      ...plan.rejected,
      ...fresh
        .filter((file) => !present.has(file.path))
        .map((file) => ({ path: file.path, reason: `文件不存在：${file.path}` })),
    ];
    await applyFileSet(files, plan.target, rejected);
    // 列表里留着文件时，被拒绝的原因用 toast 说；列表空着时红字就够了
    if (files.length > 0) {
      const notice = rejectionNoticeOf(rejected, plan.duplicates);
      if (notice !== '') useToast().show(notice);
    }
  };

  /**
   * 按当前项目配置重新识别已选的全部文件。
   * 页面记住的是识别那一刻的项目与绑定对象：项目页改了绑定的服务器、进程特征、mvn 路径，甚至删了项目之后，
   * 这里拿的还是旧对象——不重新识别就会按旧的 mvn 路径执行、按旧的服务器列表探测，项目删了也还能执行。
   */
  const syncTarget = async (): Promise<TargetSync> => {
    const current = state.files.value;
    if (current.length === 0) return { invalid: false, stale: false };
    const paths = current.map((file) => file.path);
    // 按同一套合并规则重新过一遍：识别、同模块、去重都跟选文件时一致
    const plan = planFileMerge([], EMPTY_HOT_TARGET, paths, useConfig().projects.value);
    const exists = await Promise.all(paths.map((path) => fileExists(path)));
    const missingIndex = exists.findIndex((item) => !item);
    const rejected = plan.rejected[0];
    if (missingIndex >= 0 || rejected !== undefined || plan.files.length !== paths.length) {
      const path = paths[missingIndex >= 0 ? missingIndex : 0] ?? '';
      // 文件没了、项目被删了，或不再同属一个模块：这份选择已经不能执行，节点也一并清掉
      state.fileError.value = missingIndex >= 0 ? `文件不存在：${path}` : (rejected?.reason ?? `当前选择的文件不能执行：${path}`);
      state.target.value = EMPTY_HOT_TARGET;
      state.moduleNotice.value = '';
      resetRunStateOf(state);
      probedBindingKey = '';
      return { invalid: true, stale: true };
    }
    state.fileError.value = '';
    // 类名以列表里已有的为准（用户可能用「刷新」按文件内容改过类全名）：
    // 按路径重新识别只更新归属，不覆盖类全名
    const known = new Map(current.map((file) => [file.path, file.className]));
    state.files.value = plan.files.map((file) => ({
      ...file,
      className: known.get(file.path) ?? file.className,
    }));
    state.target.value = plan.target;
    state.moduleNotice.value = moduleNoticeOf(plan.target, true);
    if (plan.target.module === null) {
      if (state.nodes.value.length > 0) resetRunStateOf(state);
      probedBindingKey = '';
      return { invalid: true, stale: true };
    }
    const key = bindingKeyOf(plan.target);
    // 节点列表是按别的绑定探测出来的：留着就会按旧的服务器执行，先清掉，由调用方决定要不要重新探测
    const stale = key !== probedBindingKey;
    if (stale) resetRunStateOf(state);
    return { invalid: false, stale };
  };

  /** 用一批路径替换整个文件列表 */
  const replaceWith = async (paths: readonly string[]): Promise<void> => {
    await acceptFiles([], paths);
  };

  /** 把一批路径追加进文件列表 */
  const appendTo = async (paths: readonly string[]): Promise<void> => {
    await acceptFiles(state.files.value, paths);
  };

  /** 从列表里移除一个文件（其余文件仍在同一个模块，归属不变） */
  const removeFile = async (path: string): Promise<void> => {
    if (isLocked()) return;
    const next = removeFileOf(state.files.value, state.target.value, path);
    await applyFileSet(next.files, next.target, []);
  };

  /** 读剪贴板里的路径 */
  const clipboardPaths = (): ClipboardPaths => {
    const clip = readClipboard().trim();
    const changed = clip !== lastClipboard;
    lastClipboard = clip;
    return { changed, paths: linesOf(clip) };
  };

  /** 清掉模块级的记忆：测试之间隔离用 */
  const forget = (): void => {
    lastClipboard = '';
    probedBindingKey = '';
  };

  /** 用探测缓存探测模块绑定的全部服务器 */
  const probeBound = async (): Promise<void> => {
    await probeServers((server) => useProbe().probe(server));
  };

  return {
    isLocked,
    probeServers,
    probeBound,
    applyFileSet,
    acceptFiles,
    syncTarget,
    replaceWith,
    appendTo,
    removeFile,
    clipboardPaths,
    forget,
  };
};
