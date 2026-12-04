/**
 * @file 热更新页的「执行」流程：重新识别目标 → 拦截 → prepare → （生产环境确认）→ execute → 记台账
 *
 * 状态由 useHotRun.ts 创建后传进来。确认框展示与真实执行共用同一份只读快照；
 * 编译/上传/替换期间禁止换文件或重新探测，避免并发批次互相覆盖。
 * 中止相关的纯规则在同目录 hot/run-outcome.ts，台账写入在 hot/run-ledger.ts。
 */
import { computed, type ComputedRef } from 'vue';
import type { PrepareRequest, TargetProcess } from '../types/run';
import { cancelRun, prepare } from '../services/hot-client';
import { useConfig } from './useConfig';
import { useToast } from './useToast';
import { isLockedPhase, resetRoundStateOf, type HotState, type RunMode } from '../components/hot/hot-rules';
import {
  diffPreviewNodesOf,
  preflightReasonOf,
  previewNodesOf,
  targetJavaMajorOf,
  uniqueServersOf,
} from './hot/run-preflight';
import { createLedgerWriter } from './hot/run-ledger';
import {
  createRunExecutor,
  settleCancelled,
  settlePrepared,
  settlePrepareFailure,
} from './hot/run-execute';
import { cancelNoticeOf, isCancelledMessage } from './hot/run-outcome';
import { nodeKeyOf, pushLogOf, subscribeRunEvents } from './useHotRun.events';
import type { TargetSource, TargetSync } from './useHotRun.probe';

/** 一轮运行的目的：execute 完整热更（prepare 后弹确认框或直接替换，最后记台账）；
 *  preview 只取差异（prepare 后弹只读差异框就收场，不替换 class，也不记台账）。 */

/** 执行流程的动作 */
export interface ExecuteActions {
  readonly canRetry: ComputedRef<boolean>;
  subscribe(): () => void;
  start(): Promise<void>;
  previewDiff(): Promise<void>;
  closeDiffPreview(): void;
  confirmExecute(): Promise<void>;
  cancelConfirm(): void;
  cancel(): void;
  retryUnfinished(): Promise<void>;
  clearLogs(): void;
  reset(): void;
}

/** 当前选择不能执行时给用户看的原因：红字优先，其次是「模块没绑定」的提示 */
const blockedNoticeOf = (state: HotState): string => {
  if (state.fileError.value !== '') return state.fileError.value;
  if (state.moduleNotice.value !== '') return state.moduleNotice.value;
  return '当前选择的文件不能执行，请重新选择';
};
/** 创建执行流程的动作 */
export const createExecuteActions = (state: HotState, targetSource: TargetSource): ExecuteActions => {
  let currentBuildId = '';
  let buildCounter = 0;
  /** 用户点过中止：prepare 正常返回后也要按中止收场，不能带着一个已取消的批次进入节点替换 */
  let cancelRequested = false;
  /** 一次 start 正在跑（含识别目标那几毫秒）：并发的第二次点击直接忽略，不会开出两个批次 */
  let starting = false;

  const pushLog = pushLogOf(state);
  const writeLedger = createLedgerWriter(state, pushLog);
  const executeRun = createRunExecutor(state, writeLedger, pushLog);
  /** prepare 期间被中止时按「已中止」收场 */
  const onPrepareCancelled = (targets: readonly TargetProcess[]): void =>
    settleCancelled(state, targets, pushLog);

  const nextBuildId = (): string => {
    buildCounter += 1;
    return `build-${Date.now().toString(36)}-${buildCounter}`;
  };

  const serverOf = (serverId: string) =>
    useConfig().servers.value.find((server) => server.id === serverId) ?? null;

  /** 编译上传或节点替换进行中（主按钮此时是「中止」） */
  const inFlight = (): boolean =>
    state.phase.value === 'preparing' || state.phase.value === 'executing';

  /** 一键热更新 */
  const start = async (): Promise<void> => {
    await launch('execute');
  };

  /** 「代码差异」：只走到取差异，取完弹出差异框就收场，不替换任何 class */
  const previewDiff = async (): Promise<void> => {
    await launch('preview');
  };

  /**
   * 启动一轮运行
   * @param mode - 这一轮的目的：完整热更还是只取差异
   */
  const launch = async (mode: RunMode): Promise<void> => {
    if (starting || isLockedPhase(state.phase.value)) return;
    const before = state.phase.value;
    // 点下去那一刻的勾选就是这一轮的目标：之后的改动（界面已锁，只能绕开它直接改）不算数
    const clickedKeys = new Set(
      state.nodes.value.filter((node) => node.selected).map((node) => nodeKeyOf(node.target)),
    );
    starting = true;
    // 同步占住页面：识别目标要查一次磁盘，这几毫秒里不能让人换文件、改勾选。
    // 借用「探测中」这个锁定状态（正在确认目标），没走到 prepare 时在 finally 里恢复
    state.phase.value = 'probing';
    try {
      await run(clickedKeys, mode);
    } finally {
      starting = false;
      // 被拦截、或绑定变了之后已重新探测：恢复点击前的阶段。
      // syncTarget 判定文件不能执行时会清空状态（阶段已是 idle），这里不动它
      if (state.phase.value === 'probing') state.phase.value = before;
    }
  };

  /**
   * 一轮运行的主体：识别目标 → 拦截 → prepare → 确认或执行
   * @param clickedKeys - 点下按钮那一刻勾选的节点（节点键）；绑定没变时这一轮只执行它们
   * @param mode - 这一轮的目的：完整热更还是只取差异
   */
  const run = async (clickedKeys: ReadonlySet<string>, mode: RunMode): Promise<void> => {
    // 页面记住的是识别那一刻的项目与绑定对象：项目页改过之后要按当前配置重新识别，
    // 不能拿旧的 mvn 路径去编译、按旧的服务器列表去连
    let sync: TargetSync;
    try {
      sync = await targetSource.syncTarget();
    } catch (err) {
      useToast().show((err as Error).message);
      return;
    }
    if (sync.invalid) {
      useToast().show(blockedNoticeOf(state));
      return;
    }
    if (sync.stale) {
      // 绑定变了：节点与勾选都作废了，页面回到可操作的状态，等用户重新勾选
      state.phase.value = 'ready';
      useToast().show('模块的绑定变了，服务器列表已更新，请重新勾选要热更的机器');
      return;
    }
    const { project, module } = state.target.value;
    if (project === null || module === null) return;
    const config = useConfig();
    const selected = state.nodes.value.filter((node) => clickedKeys.has(nodeKeyOf(node.target)));
    const reason = preflightReasonOf(selected, state.probes.value, config.servers.value, project);
    if (reason !== null) {
      // 文件与模块都还在，只是目标没选好：页面回到可操作的状态，用户改完勾选再点
      state.phase.value = 'ready';
      useToast().show(reason);
      return;
    }
    // 新一轮操作开始前清掉上一轮的提示，避免「已取消确认」与执行结果同时出现
    useToast().hide();
    const servers = uniqueServersOf(selected, config.servers.value).map((server) => ({ ...server }));
    // 完整热更只对生产服务器取差异（约定 §5.6）；「代码差异」对全部勾选的服务器取，测试环境也看得到
    const previewNodes =
      mode === 'preview'
        ? diffPreviewNodesOf(selected)
        : previewNodesOf(selected, config.servers.value);
    const targets = selected.map((node) => node.target);
    const startedAt = Date.now();
    const buildId = nextBuildId();
    currentBuildId = buildId;
    cancelRequested = false;
    resetRoundStateOf(state);
    state.stages.value = { compile: 'active', upload: 'idle', hash: 'idle', replace: 'idle' };
    state.phase.value = 'preparing';
    const files = state.files.value.map((file) => file.path);
    const classNames = state.files.value.map((file) => file.className);
    const request: PrepareRequest = {
      buildId,
      targetJavaMajorVersion: targetJavaMajorOf(selected, state.probes.value),
      project,
      module,
      javaFiles: files,
      classNames,
      servers,
      previewNodes,
    };
    try {
      const prepared = await prepare(request);
      // 中止请求落在宿主最后一次检查之后：批次已被标记为取消，不再进入确认与节点替换
      if (cancelRequested) {
        onPrepareCancelled(targets);
        return;
      }
      await settlePrepared(
        state,
        prepared,
        {
          targets,
          servers,
          classNames,
          startedAt,
          previewNodes,
          buildId,
          mode,
        },
        { pushLog, executeRun, serverNameOf: (serverId) => serverOf(serverId)?.name ?? '' },
      );
    } catch (err) {
      const message = (err as Error).message;
      // 用户点了中止、宿主在编译/上传/取差异之后停下：这是中止，不是失败
      if (isCancelledMessage(message)) {
        onPrepareCancelled(targets);
        return;
      }
      settlePrepareFailure(state, targets, message, pushLog, writeLedger, {
        notifyText:
          mode === 'preview' ? `代码差异获取失败：${message}` : `Java 热更新失败：${message}`,
        saveLedger: mode !== 'preview',
        startedAt,
      });
    }
  };

  /** 确认生产环境热更新：同步占用执行阶段，双击不会调用两次 */
  const confirmExecute = async (): Promise<void> => {
    const snapshot = state.confirmation.value;
    if (state.phase.value !== 'confirming' || snapshot === null) return;
    state.confirmVisible.value = false;
    state.confirmation.value = null;
    cancelRequested = false;
    await executeRun(currentBuildId, snapshot.targets, snapshot.startedAt);
  };

  /** 取消确认：恢复 ready，允许重新调整或再次执行 */
  const cancelConfirm = (): void => {
    if (state.phase.value !== 'confirming') return;
    state.confirmVisible.value = false;
    state.confirmation.value = null;
    state.stages.value = { ...state.stages.value, hash: 'idle', replace: 'idle' };
    state.phase.value = 'ready';
    useToast().show('已取消生产环境确认，尚未执行热更新');
  };

  /** 关闭「代码差异」预览框：差异已经取到，关掉不影响别的操作 */
  const closeDiffPreview = (): void => {
    state.diffPreviewVisible.value = false;
  };

  /** 中止：替换阶段当前节点做完即停；编译、上传与取差异没法中途打断，做完当前这一步就停 */
  const cancel = (): void => {
    if (!inFlight() || cancelRequested) return;
    cancelRequested = true;
    cancelRun(currentBuildId);
    pushLog('warn', cancelNoticeOf(state.phase.value));
  };

  const retryUnfinished = async (): Promise<void> => {
    const unfinished = state.lastRunNodes.value.filter(
      (item) => item.status === 'failed' || item.status === 'skipped',
    );
    if (unfinished.length === 0) {
      useToast().show('没有需要重试的节点');
      return;
    }
    const keys = new Set(unfinished.map((item) => nodeKeyOf(item.process)));
    for (const node of state.nodes.value) {
      node.selected = keys.has(nodeKeyOf(node.target));
    }
    await start();
  };

  const clearLogs = (): void => {
    state.logs.value = [];
  };

  const reset = (): void => {
    currentBuildId = '';
    buildCounter = 0;
    cancelRequested = false;
    starting = false;
    state.confirmation.value = null;
  };

  const canRetry = computed(
    () =>
      state.lastRunNodes.value.some((item) => item.status === 'failed' || item.status === 'skipped') &&
      state.phase.value === 'finished',
  );

  return {
    canRetry,
    subscribe: () => subscribeRunEvents(state, () => currentBuildId),
    start,
    previewDiff,
    closeDiffPreview,
    confirmExecute,
    cancelConfirm,
    cancel,
    retryUnfinished,
    clearLogs,
    reset,
  };
};
