/**
 * @file preload → 渲染进程的事件桥（CommonJS，preload 侧共享模块）
 *
 * 把链路与下载过程中的进度以 CustomEvent 派发到 document，渲染进程经 src/services/hot-client.ts 订阅。
 * 事件名与 detail 的字段是跨 preload 边界的契约（见实施约定 §3「事件」一节）：
 *   hr:log       { buildId, line: { time, level, text } }
 *   hr:node      { buildId, node: NodeResult }
 *   hr:download  { version, received, total, done, error }
 * 调用方不要绕过本模块自己 dispatchEvent：字段统一在这里拼装，避免各处手拼时漏字段或多字段。
 */

/** 事件名（与渲染层 hot-client.ts 的监听一致） */
const EVENTS = Object.freeze({
  LOG: 'hr:log',
  NODE: 'hr:node',
  DOWNLOAD: 'hr:download',
});

/** 向渲染进程派发自定义事件
 * @param {string} name - 事件名
 * @param {unknown} detail - 事件的 detail
 */
const emit = (name, detail) => {
  document.dispatchEvent(new CustomEvent(name, { detail }));
};

/**
 * 推送一行执行日志
 * @param {string} buildId - 本次热更新的批次号，渲染层据此只显示当前这一次的日志
 * @param {'info' | 'ok' | 'warn' | 'error'} level - 级别
 * @param {string} text - 日志文本
 */
const emitLog = (buildId, level, text) => {
  emit(EVENTS.LOG, { buildId, line: { time: Date.now(), level, text } });
};

/**
 * 推送一次节点状态（每个节点开始与结束时各一次）
 * @param {string} buildId - 批次号
 * @param {object} node - NodeResult（结构见 src/types/run.ts）
 */
const emitNode = (buildId, node) => {
  emit(EVENTS.NODE, { buildId, node });
};

/**
 * 推送下载进度
 * @param {object} progress - DownloadEvent：{ version, received, total, done, error }
 */
const emitDownload = (progress) => {
  emit(EVENTS.DOWNLOAD, progress);
};

module.exports = { EVENTS, emitLog, emitNode, emitDownload };
