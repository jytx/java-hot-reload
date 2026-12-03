/**
 * @file 假宿主测试的辅助：收集 document 上的进度事件，配合假定时器把异步链路推进到结束
 *
 * 事件收集直接监听 document（与 src/services/hot-client.ts 的订阅方式相同），用来断言假宿主推送的事件
 * 名称与字段和契约一致；推进函数小步前进，便于在中途插入「取消」之类的操作。
 */
import { vi } from 'vitest';
import type { RunLogEvent, RunNodeEvent, DownloadEvent } from '../../src/types/run';

/** 收集到的三类进度事件 */
export interface CollectedEvents {
  readonly log: RunLogEvent[];
  readonly node: RunNodeEvent[];
  readonly download: DownloadEvent[];
}

/** 开始收集：事件数组与停止函数 */
export interface EventCollector {
  readonly events: CollectedEvents;
  stop(): void;
}

/** 开始收集 document 上的三类进度事件，返回数组会随事件到达不断增长 */
export const collectEvents = (): EventCollector => {
  const events: CollectedEvents = { log: [], node: [], download: [] };
  const detailOf = <T>(event: Event): T => (event as CustomEvent<T>).detail;
  const listeners: ReadonlyArray<readonly [string, (event: Event) => void]> = [
    ['hr:log', (event: Event): void => { events.log.push(detailOf<RunLogEvent>(event)); }],
    ['hr:node', (event: Event): void => { events.node.push(detailOf<RunNodeEvent>(event)); }],
    ['hr:download', (event: Event): void => { events.download.push(detailOf<DownloadEvent>(event)); }],
  ];
  for (const [name, listener] of listeners) document.addEventListener(name, listener);
  return {
    events,
    stop: (): void => {
      for (const [name, listener] of listeners) document.removeEventListener(name, listener);
    },
  };
};

/** 对象的键（排好序），用来断言事件的字段不多不少 */
export const keysOf = (value: object): string[] => Object.keys(value).sort();

/**
 * 把一个依赖定时器的异步调用推进到结束：每步推进 stepMs 毫秒并刷新微任务，直到 promise 落定
 * @param promise - 被测的异步调用
 * @param maxSteps - 最多推进多少步，超过说明链路没有结束
 * @param stepMs - 每步推进的毫秒数
 * @returns promise 的结果；promise 拒绝时原样抛出
 */
export const settleWith = async <T>(promise: Promise<T>, maxSteps: number, stepMs: number): Promise<T> => {
  let settled: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown } | undefined;
  promise.then(
    (value: T): void => {
      settled = { ok: true, value };
    },
    (error: unknown): void => {
      settled = { ok: false, error };
    },
  );
  for (let step = 0; step < maxSteps && settled === undefined; step += 1) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  if (settled === undefined) throw new Error(`推进 ${maxSteps} 步后仍未结束`);
  if (settled.ok) return settled.value;
  throw settled.error;
};

/** 推进一步（stepMs 毫秒）并刷新微任务，用于「执行到一半再做点别的」的用例 */
export const tick = async (stepMs: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(stepMs);
};
