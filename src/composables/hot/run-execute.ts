/**
 * @file 一轮运行的收场（组合式函数）：prepare 期间被中止的收场，以及节点替换阶段的结果、流水线、台账与通知
 *
 * 从 useHotRun.execute.ts 拆出：prepare 与确认留在执行流程里，收场自成一段，
 * 单独成文件让两个文件都在 300 行以内。
 * composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { TargetProcess } from '../../types/run';
import { execute, notify } from '../../services/hot-client';
import { summarizeRun, type HotState } from '../../components/hot/hot-rules';
import { applyNodeResults, interruptedNodeResults, type LogPusher } from '../useHotRun.events';
import { cancelledRun, restingStagesOf } from './run-outcome';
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
