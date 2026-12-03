/**
 * @file 热更新页的「执行」流程：重新识别目标 → 拦截 → prepare → （生产环境确认）→ execute → 记台账
 *
 * 状态由 useHotRun.ts 创建后传进来。确认框展示与真实执行共用同一份只读快照；
 * 编译/上传/替换期间禁止换文件或重新探测，避免并发批次互相覆盖。
 * 中止相关的纯规则（认出「已取消」、中止时的结果与阶段）在同目录的 hot/run-outcome.ts，
 * 台账写入在 hot/run-ledger.ts。
 */
import { computed, type ComputedRef } from 'vue';
import type { PrepareRequest, TargetProcess } from '../types/run';
import { cancelRun, notify, prepare } from '../services/hot-client';
import { useConfig } from './useConfig';
import { useToast } from './useToast';
import { failedRun, isLockedPhase, type HotState } from '../components/hot/hot-rules';
import { preflightReasonOf, previewNodesOf, targetJavaMajorOf, uniqueServersOf } from './hot/run-preflight';
import { createLedgerWriter } from './hot/run-ledger';
import { createRunExecutor, settleCancelled } from './hot/run-execute';
import { cancelNoticeOf, isCancelledMessage, prepareFailureStages } from './hot/run-outcome';
import {
  applyNodeResults,
  interruptedNodeResults,
  nodeKeyOf,
  pushLogOf,
  subscribeRunEvents,
} from './useHotRun.events';
import type { TargetSource, TargetSync } from './useHotRun.probe';

/** 执行流程的动作 */
export interface ExecuteActions {
  readonly canRetry: ComputedRef<boolean>;
  subscribe(): () => void;
  start(): Promise<void>;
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
      await run(clickedKeys);
    } finally {
      starting = false;
      // 被拦截、或绑定变了之后已重新探测：恢复点击前的阶段。
      // syncTarget 判定文件不能执行时会清空状态（阶段已是 idle），这里不动它
      if (state.phase.value === 'probing') state.phase.value = before;
    }
  };

  /**
   * 一键热更新的主体：识别目标 → 拦截 → prepare → 确认或执行
   * @param clickedKeys - 点下按钮那一刻勾选的节点（节点键）；绑定没变时这一轮只执行它们
   */
  const run = async (clickedKeys: ReadonlySet<string>): Promise<void> => {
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
      useToast().show('模块的绑定变了，已按新的绑定重新探测；请确认节点后再点一次');
      await targetSource.probeBound();
      return;
    }
    const { project, module } = state.target.value;
    if (project === null || module === null) return;
    const config = useConfig();
    const selected = state.nodes.value.filter((node) => clickedKeys.has(nodeKeyOf(node.target)));
    const reason = preflightReasonOf(selected, state.probes.value, config.servers.value, project);
    if (reason !== null) {
      useToast().show(reason);
      return;
    }
    // 新一轮操作开始前清掉上一轮的提示，避免「已取消确认」与执行结果同时出现
    useToast().hide();
    const servers = uniqueServersOf(selected, config.servers.value).map((server) => ({ ...server }));
    const previewNodes = previewNodesOf(selected, config.servers.value);
    const targets = selected.map((node) => node.target);
    const startedAt = Date.now();
    const buildId = nextBuildId();
    currentBuildId = buildId;
    cancelRequested = false;
    state.logs.value = [];
    state.classFiles.value = [];
    state.majorVersion.value = null;
    state.diffs.value = [];
    state.confirmVisible.value = false;
    state.confirmation.value = null;
    state.result.value = null;
    state.ledgerSaved.value = false;
    state.lastRunNodes.value = [];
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
      state.classFiles.value = prepared.classFiles;
      state.majorVersion.value = prepared.majorVersion;
      state.diffs.value = prepared.diffs;
      for (const failed of prepared.failedServers) {
        const server = serverOf(failed.serverId);
        pushLog('error', `[${server?.name ?? failed.serverId}] 上传失败：${failed.error}`);
      }
      state.stages.value = {
        compile: 'done',
        upload: prepared.failedServers.length > 0 ? 'fail' : 'done',
        hash: 'active',
        replace: 'idle',
      };
      state.confirmation.value = {
        targets,
        servers,
        classNames,
        classCount: prepared.classFiles.length,
        startedAt,
      };
      if (previewNodes.length > 0) {
        state.phase.value = 'confirming';
        state.confirmVisible.value = true;
        return;
      }
      await executeRun(buildId, targets, startedAt);
    } catch (err) {
      const message = (err as Error).message;
      // 用户点了中止、宿主在编译/上传/取差异之后停下：这是中止，不是失败
      if (isCancelledMessage(message)) {
        onPrepareCancelled(targets);
        return;
      }
      pushLog('error', message);
      const nodeResults = interruptedNodeResults(targets, state, message);
      applyNodeResults(state, nodeResults);
      state.result.value = failedRun(message, targets.length);
      state.lastRunNodes.value = nodeResults;
      state.stages.value = prepareFailureStages(message);
      state.phase.value = 'finished';
      state.ledgerSaved.value = writeLedger(nodeResults, Date.now() - startedAt);
      notify(`Java 热更新失败：${message}`);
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
    confirmExecute,
    cancelConfirm,
    cancel,
    retryUnfinished,
    clearLogs,
    reset,
  };
};
