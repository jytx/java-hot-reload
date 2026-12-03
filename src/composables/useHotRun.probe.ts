/**
 * @file 热更新页的「识别与探测」流程：选文件 → 认出项目与模块 → 探测目标节点
 *
 * 单独成文件的原因：这一段自成一体（选文件的三条路径 + 一次探测 + 项目配置变化后的重新识别），
 * 与执行流程互不依赖，拆开后两个文件都在 300 行以内。
 * 状态由 useHotRun.ts 创建后传进来（工厂函数），本模块不持有自己的状态。
 * 节点勾选在同目录的 hot/node-selection.ts，识别规则在 core/java-path.ts 的 identifyTarget。
 */
import type { ProbeResult } from '../types/probe';
import type { ServerConfig } from '../types/config';
import { fileExists, getPathForFile, pickFile, readClipboard } from '../services/hot-client';
import { useConfig } from './useConfig';
import { useProbe } from './useProbe';
import { useToast } from './useToast';
import { bindingKeyOf, identifyTarget, isJavaFilePath } from '../core/java-path';
import {
  isLockedPhase,
  resetRunStateOf,
  type HotState,
  type HotTarget,
} from '../components/hot/hot-rules';
import { mergeProbeOutcomes, type ServerOutcome } from './hot/probe-outcome';

/** 按当前项目配置重新识别的结果 */
export interface TargetSync {
  /** 当前文件不合法、项目被删了，或模块没有绑定：这份选择不能执行 */
  readonly invalid: boolean;
  /** 页面上的节点列表已经对不上当前的项目配置（需要重新探测，或已被清空） */
  readonly stale: boolean;
}

/** 执行流程需要的识别能力：执行前按当前项目配置重新识别，绑定变了就重新探测 */
export interface TargetSource {
  /** 按当前项目配置重新识别已选的文件 */
  syncTarget(): Promise<TargetSync>;
  /** 用探测缓存探测模块绑定的全部服务器（绑定变了之后由执行流程触发，不强制重连） */
  probeBound(): Promise<void>;
}

/** 识别与探测的动作 */
export interface ProbeActions extends TargetSource {
  /** 应用一个文件路径：校验、识别项目与模块，然后探测目标节点 */
  applyFile(path: string): Promise<void>;
  /** 进入插件时自动填入文件：剪贴板里是新路径才切换，否则保留当前选择；项目配置变了就重新探测 */
  autoFill(): Promise<void>;
  /** 探测模块绑定的全部服务器，并按进程特征筛出目标节点 */
  probeServers(probeOne: (server: ServerConfig) => Promise<ProbeResult>): Promise<void>;
  /** 重新探测（强制连一次，忽略探测缓存） */
  reprobe(): Promise<void>;
  /** 用户点了「点击选择文件」 */
  pick(): Promise<void>;
  /** 用户拖了一个文件进来 */
  drop(file: File): Promise<void>;
  /** 用户在输入框里回车提交了路径 */
  submit(path: string): Promise<void>;
  /** 清掉模块级的记忆（上次读到的剪贴板、节点列表对应的绑定）：测试之间隔离用 */
  reset(): void;
}

/** 还没有识别出任何东西时的目标 */
const EMPTY_TARGET: HotTarget = { project: null, module: null, className: '', moduleName: '' };

/** 创建识别与探测的动作 */
export const createProbeActions = (state: HotState): ProbeActions => {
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

  /** 应用一个文件路径：校验、识别项目与模块，然后探测目标节点 */
  const applyFile = async (path: string): Promise<void> => {
    if (isLocked()) {
      useToast().show('正在探测或执行热更新，请完成或中止后再更换文件');
      return;
    }
    state.filePath.value = path;
    state.fileError.value = '';
    state.moduleNotice.value = '';
    state.target.value = EMPTY_TARGET;
    resetRunStateOf(state);
    probedBindingKey = '';
    if (!isJavaFilePath(path)) {
      state.fileError.value = `不是 .java 文件：${path}`;
      return;
    }
    if (!(await fileExists(path))) {
      state.fileError.value = `文件不存在：${path}`;
      return;
    }
    const identity = identifyTarget(path, useConfig().projects.value);
    if (!identity.ok) {
      state.fileError.value = identity.error;
      return;
    }
    state.target.value = identity.target;
    state.moduleNotice.value = identity.notice;
    if (identity.target.module === null) return;
    try {
      useConfig().saveLastFile(path);
    } catch (err) {
      state.logs.value.push({
        time: Date.now(),
        level: 'warn',
        text: `上次选择的文件没能保存：${(err as Error).message}`,
      });
    }
    await probeServers((server) => useProbe().probe(server));
  };

  /**
   * 按当前项目配置重新识别已选的文件。
   * 页面记住的是识别那一刻的项目与绑定对象：项目页改了绑定的服务器、进程特征、mvn 路径，甚至删了项目之后，
   * 这里拿的还是旧对象——不重新识别就会按旧的 mvn 路径执行、按旧的服务器列表探测，项目删了也还能执行。
   */
  const syncTarget = async (): Promise<TargetSync> => {
    const path = state.filePath.value;
    if (path === '') return { invalid: false, stale: false };
    const identity = identifyTarget(path, useConfig().projects.value);
    const present = isJavaFilePath(path) && (await fileExists(path));
    if (!identity.ok || !present) {
      // 文件没了、项目被删了，或不再在任何工程根目录下：这份选择已经不能执行，节点也一并清掉
      state.fileError.value = identity.ok ? `文件不存在：${path}` : identity.error;
      state.target.value = EMPTY_TARGET;
      state.moduleNotice.value = '';
      resetRunStateOf(state);
      probedBindingKey = '';
      return { invalid: true, stale: true };
    }
    state.fileError.value = '';
    state.target.value = identity.target;
    state.moduleNotice.value = identity.notice;
    if (identity.target.module === null) {
      if (state.nodes.value.length > 0) resetRunStateOf(state);
      probedBindingKey = '';
      return { invalid: true, stale: true };
    }
    const key = bindingKeyOf(identity.target);
    // 节点列表是按别的绑定探测出来的：留着就会按旧的服务器执行，先清掉，由调用方决定要不要重新探测
    const stale = key !== probedBindingKey;
    if (stale) resetRunStateOf(state);
    return { invalid: false, stale };
  };

  /**
   * 进入插件时自动填入文件：剪贴板里是新复制的 .java 路径就切换过去，否则保留当前选择；
   * 还没有任何选择时恢复上次选择的文件。项目配置变了的话按新配置重新探测。
   */
  const autoFill = async (): Promise<void> => {
    if (isLocked()) return;
    const clip = readClipboard().trim();
    const clipboardChanged = clip !== lastClipboard;
    lastClipboard = clip;
    // 只在剪贴板内容变了的时候才跟着切换：否则剪贴板里残留的另一个路径会在每次切回本页时盖掉手选的文件
    if (clipboardChanged && isJavaFilePath(clip) && (await fileExists(clip))) {
      await applyFile(clip);
      return;
    }
    const sync = await syncTarget();
    if (state.target.value.project !== null) {
      if (!sync.invalid && sync.stale) await probeServers((server) => useProbe().probe(server));
      return;
    }
    const last = useConfig().lastFile.value.trim();
    if (isJavaFilePath(last) && (await fileExists(last))) {
      await applyFile(last);
    }
  };

  /** 用探测缓存探测模块绑定的全部服务器 */
  const probeBound = async (): Promise<void> => {
    await probeServers((server) => useProbe().probe(server));
  };

  /** 重新探测：先按当前项目配置重新识别，再强制连一次服务器（忽略探测缓存） */
  const reprobe = async (): Promise<void> => {
    if (isLocked()) return;
    await syncTarget();
    await probeServers((server) => useProbe().reprobe(server));
  };

  /** 用户点了「点击选择文件」 */
  const pick = async (): Promise<void> => {
    const picked = pickFile('选择要热更新的 .java 文件', '', [
      { name: 'Java 源文件', extensions: ['java'] },
    ]);
    const first = picked[0];
    if (first === undefined || first === '') return;
    await applyFile(first);
  };

  /** 用户拖了一个文件进来 */
  const drop = async (file: File): Promise<void> => {
    const path = getPathForFile(file);
    if (path === '') {
      useToast().show('取不到这个文件的真实路径，请用「点击选择文件」');
      return;
    }
    await applyFile(path);
  };

  /** 用户在输入框里回车提交了路径 */
  const submit = async (path: string): Promise<void> => {
    const trimmed = path.trim();
    if (trimmed === '') return;
    await applyFile(trimmed);
  };

  /** 清掉模块级的记忆：测试之间隔离用 */
  const reset = (): void => {
    lastClipboard = '';
    probedBindingKey = '';
  };

  return {
    applyFile,
    autoFill,
    probeServers,
    syncTarget,
    probeBound,
    reprobe,
    pick,
    drop,
    submit,
    reset,
  };
};
