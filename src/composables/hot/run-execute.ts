/**
 * @file 一轮运行的收场（组合式函数）：prepare 期间被中止的收场，以及节点替换阶段的结果、流水线、台账与通知
 *
 * 从 useHotRun.execute.ts 拆出：prepare 与确认留在执行流程里，收场自成一段，
 * 单独成文件让两个文件都在 300 行以内。
 * composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { PrepareResult, TargetProcess } from '../../types/run';
import type { ServerConfig } from '../../types/config';
import { discardRun, execute, notify } from '../../services/hot-client';
import { summarizeRun, failedRun, type HotState, type RunMode } from '../../components/hot/hot-rules';
import { applyNodeResults, interruptedNodeResults, type LogPusher } from '../useHotRun.events';
import { cancelledRun, prepareFailureStages, restingStagesOf } from './run-outcome';
import type { LedgerWriter } from './run-ledger';

/**
 * 一轮运行在 prepare 期间被用户中止（宿主在编译、上传或取差异之后停下）：
 * 按「已中止」收场——不算失败、不记台账、不通知，节点回到待执行，也没有可重试的节点
 * @param state - 页面状态
 * @param targets - 本次计划执行的节点
 * @param pushLog - 追加一行日志的函数
 */
export const settleCancelled = (
  state: HotState,
  targets: readonly TargetProcess[],
  pushLog: LogPusher,
): void => {
  state.result.value = cancelledRun(targets.length);
  state.lastRunNodes.value = [];
  state.stages.value = restingStagesOf(state.stages.value);
  state.ledgerSaved.value = false;
  state.phase.value = 'finished';
  pushLog('warn', '已中止，没有进入节点替换');
};

/** 执行节点替换的函数：耗时从 prepare 前开始算（startedAt），包含编译与上传 */
export type RunExecutor = (
  buildId: string,
  targets: readonly TargetProcess[],
  startedAt: number,
) => Promise<void>;

/**
 * prepare 成功后的收尾
 * @param state - 页面状态
 * @param prepared - prepare 的结果
 * @param context - 这一轮的上下文
 * @param deps - 收尾要用的外部动作
 */
export interface PreparedContext {
  /** 本次要处理的节点 */
  readonly targets: readonly TargetProcess[];
  /** 本次涉及的服务器 */
  readonly servers: readonly ServerConfig[];
  /** 本次编译的类全名 */
  readonly classNames: readonly string[];
  /** 本轮开始的时刻（毫秒时间戳） */
  readonly startedAt: number;
  /** 取差异用的节点 */
  readonly previewNodes: readonly TargetProcess[];
  /** 批次号 */
  readonly buildId: string;
  /** 这一轮的目的 */
  readonly mode: RunMode;
}

/** 收尾要用的外部动作 */
export interface PreparedDeps {
  /** 追加一行日志 */
  readonly pushLog: LogPusher;
  /** 执行节点替换 */
  readonly executeRun: RunExecutor;
  /** 按服务器 id 取服务器名；取不到时返回空串 */
  readonly serverNameOf: (serverId: string) => string;
}

/**
 * prepare 成功后的收尾：按目的分两条路
 * - preview（只取差异）：弹出只读的差异框就收场，不替换任何 class，也不记台账；
 * - execute（完整热更）：填确认快照，有生产节点就弹确认框，没有就直接替换。
 * @param state - 页面状态
 * @param prepared - prepare 的结果
 * @param context - 这一轮的上下文
 * @param deps - 收尾要用的外部动作
 */
export const settlePrepared = async (
  state: HotState,
  prepared: PrepareResult,
  context: PreparedContext,
  deps: PreparedDeps,
): Promise<void> => {
  state.classFiles.value = prepared.classFiles;
  state.majorVersion.value = prepared.majorVersion;
  state.diffs.value = prepared.diffs;
  for (const failed of prepared.failedServers) {
    const name = deps.serverNameOf(failed.serverId);
    deps.pushLog('error', `[${name === '' ? failed.serverId : name}] 上传失败：${failed.error}`);
  }
  state.stages.value = {
    compile: 'done',
    upload: prepared.failedServers.length > 0 ? 'fail' : 'done',
    hash: 'active',
    replace: 'idle',
  };
  // 只取差异：到此为止，不替换任何 class，也不记台账
  if (context.mode === 'preview') {
    discardRun(context.buildId);
    state.stages.value = { ...state.stages.value, hash: 'done' };
    state.phase.value = 'ready';
    state.diffPreviewVisible.value = true;
    deps.pushLog('info', `已取到 ${prepared.diffs.length} 条差异，未执行热更新`);
    return;
  }
  state.confirmation.value = {
    targets: context.targets,
    servers: context.servers,
    classNames: context.classNames,
    classCount: prepared.classFiles.length,
    startedAt: context.startedAt,
  };
  if (context.previewNodes.length > 0) {
    state.phase.value = 'confirming';
    state.confirmVisible.value = true;
    return;
  }
  await deps.executeRun(context.buildId, context.targets, context.startedAt);
};

/**
 * prepare 失败时的收场
 * @param state - 页面状态
 * @param targets - 本次计划执行的节点
 * @param message - 失败原因
 * @param pushLog - 追加一行日志的函数
 * @param writeLedger - 写台账的函数
 * @param options - 收场方式
 */
export interface PrepareFailureOptions {
  /** 系统通知的正文 */
  readonly notifyText: string;
  /** 是否记台账：只取差异、不执行热更新的那一轮不记 */
  readonly saveLedger: boolean;
  /** 本轮开始的时刻（毫秒时间戳），记台账时算耗时用 */
  readonly startedAt: number;
}

/**
 * prepare 抛异常时的收场：失败结果、流水线阶段、错误日志与通知
 * @param state - 页面状态
 * @param targets - 本次计划执行的节点
 * @param message - 失败原因
 * @param pushLog - 追加一行日志的函数
 * @param writeLedger - 写台账的函数
 * @param options - 收场方式
 */
export const settlePrepareFailure = (
  state: HotState,
  targets: readonly TargetProcess[],
  message: string,
  pushLog: LogPusher,
  writeLedger: LedgerWriter,
  options: PrepareFailureOptions,
): void => {
  pushLog('error', message);
  const nodeResults = interruptedNodeResults(targets, state, message);
  applyNodeResults(state, nodeResults);
  state.result.value = failedRun(message, targets.length);
  state.lastRunNodes.value = nodeResults;
  state.stages.value = prepareFailureStages(message);
  state.phase.value = 'finished';
  state.ledgerSaved.value = options.saveLedger
    ? writeLedger(nodeResults, Date.now() - options.startedAt)
    : false;
  notify(options.notifyText);
};

/**
 * 创建执行节点替换的函数
 * @param state - 页面状态
 * @param writeLedger - 写台账的函数
 * @param pushLog - 追加一行日志的函数
 * @returns 执行节点替换的函数
 */
export const createRunExecutor = (
  state: HotState,
  writeLedger: LedgerWriter,
  pushLog: LogPusher,
): RunExecutor => async (buildId, targets, startedAt) => {
  state.phase.value = 'executing';
  state.confirmation.value = null;
  state.stages.value = { ...state.stages.value, hash: 'active' };
  try {
    const outcome = await execute(buildId, [...targets]);
    applyNodeResults(state, outcome.nodes);
    const summary = summarizeRun(outcome.nodes, outcome.cancelled);
    state.result.value = summary;
    state.lastRunNodes.value = outcome.nodes;
    state.stages.value = {
      ...state.stages.value,
      hash: 'done',
      replace: summary.failed > 0 ? 'fail' : 'done',
    };
    state.phase.value = 'finished';
    state.ledgerSaved.value = writeLedger(outcome.nodes, Date.now() - startedAt);
    notify(
      `Java 热更新${summary.failed > 0 ? '部分失败' : '完成'}：${summary.succeeded}/${summary.total} 个节点成功`,
    );
  } catch (err) {
    const message = (err as Error).message;
    pushLog('error', message);
    const nodeResults = interruptedNodeResults(targets, state, message);
    applyNodeResults(state, nodeResults);
    state.result.value = { ...summarizeRun(nodeResults, false), error: message };
    state.lastRunNodes.value = nodeResults;
    state.stages.value = { ...state.stages.value, hash: 'done', replace: 'fail' };
    state.phase.value = 'finished';
    state.ledgerSaved.value = writeLedger(nodeResults, Date.now() - startedAt);
    notify(`Java 热更新失败：${message}`);
  }
};
