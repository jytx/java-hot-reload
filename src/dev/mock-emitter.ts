/**
 * @file 假宿主的事件派发（仅开发环境）：与 public/host/event-bridge.js 同形
 *
 * 真实链路通过 event-bridge.js 向 document 派发 CustomEvent，渲染层经 src/services/hot-client.ts 订阅。
 * 假宿主必须推送一模一样的事件名与字段（实施约定 §3「事件」、§6），字段不增不减，
 * 否则开发环境走查通过的界面拿到真实链路上会缺字段。事件名与字段形状以 src/types/run.ts 的三个事件接口为准。
 */
import type { RunLogEvent, RunNodeEvent, DownloadEvent, LogLine, NodeResult } from '../types/run';

/** 事件名（与 event-bridge.js 的 EVENTS、hot-client.ts 的 EVENTS 一致） */
const EVENTS = Object.freeze({
  log: 'hr:log',
  node: 'hr:node',
  download: 'hr:download',
});

/** 向渲染进程派发自定义事件 */
const emit = <T>(name: string, detail: T): void => {
  document.dispatchEvent(new CustomEvent<T>(name, { detail }));
};

/**
 * 推送一行执行日志（事件 hr:log）
 * @param buildId - 本次热更新的批次号，渲染层据此只显示当前这一次的日志
 * @param level - 级别
 * @param text - 日志文本
 */
export const emitLog = (buildId: string, level: LogLine['level'], text: string): void => {
  emit<RunLogEvent>(EVENTS.log, { buildId, line: { time: Date.now(), level, text } });
};

/**
 * 推送一次节点状态（事件 hr:node，每个节点开始与结束时各一次）
 * @param buildId - 批次号
 * @param node - 节点结果
 */
export const emitNode = (buildId: string, node: NodeResult): void => {
  emit<RunNodeEvent>(EVENTS.node, { buildId, node });
};

/**
 * 推送下载 / 推送安装进度（事件 hr:download）
 * @param progress - 进度：{ version, received, total, done, error }
 */
export const emitDownload = (progress: DownloadEvent): void => {
  emit<DownloadEvent>(EVENTS.download, progress);
};
