/**
 * @file 热更新页的进度事件订阅与结果回写：按批次号归属 hr:log 与 hr:node，把节点结果写回节点列表
 *
 * 从 useHotRun.execute.ts 拆出：事件处理只更新展示状态，不参与编排，
 * 单独文件让执行流程保持在 300 行以内。
 */
import type { NodeResult, RunLogEvent, RunNodeEvent, TargetProcess } from '../types/run';
import { onRunLog, onRunNode } from '../services/hot-client';
import type { HotState } from '../components/hot/hot-rules';

/** 日志最多保留的条数 */
const MAX_LOG_LINES = 2000;

/** 追加一行日志的函数：宿主事件与执行流程的本地日志共用同一种 */
export type LogPusher = (level: RunLogEvent['line']['level'], text: string) => void;

/**
 * 造一个往页面日志里追加一行的函数，超过上限时裁掉最早的
 * @param state - 页面状态
 * @returns 追加日志的函数
 */
export const pushLogOf = (state: HotState): LogPusher => (level, text) => {
  state.logs.value.push({ time: Date.now(), level, text });
  if (state.logs.value.length > MAX_LOG_LINES) {
    state.logs.value.splice(0, state.logs.value.length - MAX_LOG_LINES);
  }
};

/**
 * 创建进度事件订阅
 * @param state - 页面状态
 * @param currentBuildId - 取当前批次号；执行流程切换批次后，旧批次的事件会被忽略
 * @returns 退订函数
 */
export const subscribeRunEvents = (
  state: HotState,
  currentBuildId: () => string,
): (() => void) => {
  const pushLog = pushLogOf(state);

  /** 收到一行执行日志 */
  const handleLog = (event: RunLogEvent): void => {
    if (event.buildId !== currentBuildId()) return;
    pushLog(event.line.level, event.line.text);
  };

  /** 收到一次节点状态变化 */
  const handleNode = (event: RunNodeEvent): void => {
    if (event.buildId !== currentBuildId()) return;
    const node = nodeOfTarget(state, event.node.process);
    if (node === undefined) return;
    node.status = event.node.status;
    node.classLoaderHash = event.node.classLoaderHash;
    node.message = event.node.message;
    if (event.node.status === 'running') {
      state.stages.value = { ...state.stages.value, hash: 'done', replace: 'active' };
    }
  };

  const unsubscribeLog = onRunLog(handleLog);
  const unsubscribeNode = onRunNode(handleNode);
  return () => {
    unsubscribeLog();
    unsubscribeNode();
  };
};

/**
 * 节点的键：服务器加 PID，唯一确定一个目标节点
 * @param target - 目标节点
 * @returns 形如「服务器ID/PID」的键
 */
export const nodeKeyOf = (target: { readonly serverId: string; readonly pid: number }): string =>
  `${target.serverId}/${target.pid}`;

/**
 * 在节点列表里找到某个目标节点对应的展示节点
 * @param state - 页面状态
 * @param target - 目标节点
 * @returns 展示节点；列表里没有时为 undefined
 */
export const nodeOfTarget = (
  state: HotState,
  target: { readonly serverId: string; readonly pid: number },
): HotState['nodes']['value'][number] | undefined =>
  state.nodes.value.find(
    (candidate) => nodeKeyOf(candidate.target) === nodeKeyOf(target),
  );

/**
 * 把一批节点结果写回节点列表（状态、hash、原因）
 * @param state - 页面状态
 * @param nodeResults - 节点结果
 */
export const applyNodeResults = (state: HotState, nodeResults: readonly NodeResult[]): void => {
  for (const item of nodeResults) {
    const node = nodeOfTarget(state, item.process);
    if (node === undefined) continue;
    node.status = item.status;
    node.classLoaderHash = item.classLoaderHash;
    node.message = item.message;
  }
};

/**
 *  execute 整体抛异常时，把目标节点收成结果：已完成的保留，其余标为未执行
 * @param targets - 本次目标节点
 * @param state - 页面状态
 * @param error - 异常原因
 * @returns 节点结果
 */
export const interruptedNodeResults = (
  targets: readonly TargetProcess[],
  state: HotState,
  error: string,
): NodeResult[] =>
  targets.map((target) => {
    const node = nodeOfTarget(state, target);
    const status = node?.status === 'ok' || node?.status === 'failed' ? node.status : 'skipped';
    return {
      process: node?.target ?? target,
      status,
      classLoaderHash: status === 'ok' ? (node?.classLoaderHash ?? null) : null,
      message: status === 'skipped' ? `执行中断：${error}` : (node?.message ?? ''),
    };
  });
