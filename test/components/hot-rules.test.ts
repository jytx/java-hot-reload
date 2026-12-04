/**
 * @file 热更新页纯规则的测试：结果汇总与文案格式化
 *
 * 执行前的检查（目标 JVM 版本、拦截原因、涉及的服务器、取差异的节点）搬到
 * src/composables/hot/run-preflight.ts 之后，用例在 test/composables/hot/run-preflight.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { summarizeRun } from '../../src/components/hot/hot-rules';
import {
  formatLogTime,
  formatNodeState,
  formatStartedAt,
  formatResultText,
  nodeStateToneOf,
  resultToneOf,
  selectionSummaryOf,
  serverStateOf,
} from '../../src/components/hot/hot-format';
import { makeHotNode as makeNode, makeNodeResult, makeTargetProcess } from '../helpers';

describe('summarizeRun', () => {
  it('统计成功、失败、未执行，并记下第一个失败的节点', () => {
    const summary = summarizeRun(
      [
        makeNodeResult({ status: 'ok' }),
        makeNodeResult({ status: 'failed', message: 'retransform error!', process: makeTargetProcess({ serverId: 's2', pid: 8902, serverName: '192.168.1.102' }) }),
        makeNodeResult({ status: 'skipped' }),
      ],
      false,
    );
    expect(summary.total).toBe(3);
    expect(summary.succeeded).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.failure?.serverName).toBe('192.168.1.102');
    expect(summary.failure?.pid).toBe(8902);
  });

  it('全部成功时没有失败节点', () => {
    const summary = summarizeRun([makeNodeResult({ status: 'ok' })], false);
    expect(summary.failure).toBeNull();
  });
});

describe('文案格式化', () => {
  it('结果条：全部成功', () => {
    const summary = summarizeRun([makeNodeResult({ status: 'ok' }), makeNodeResult({ status: 'ok' })], false);
    expect(formatResultText(summary, true)).toBe('2/2 节点成功，已记入台账');
    expect(resultToneOf(summary)).toBe('ok');
  });

  it('结果条：有失败时写明停在哪台哪个进程', () => {
    const summary = summarizeRun(
      [
        makeNodeResult({ status: 'ok' }),
        makeNodeResult({ status: 'failed', message: 'attempted to add a method', process: makeTargetProcess({ serverId: 's2', pid: 8902, serverName: '192.168.1.102' }) }),
      ],
      false,
    );
    expect(formatResultText(summary, true)).toContain('1/2 节点成功后已停止');
    expect(formatResultText(summary, true)).toContain('192.168.1.102 / PID 8902');
    expect(resultToneOf(summary)).toBe('fail');
  });

  it('结果条：失败原因完整显示，并提示查看下方日志', () => {
    const reason = `java.lang.UnsupportedOperationException: class redefinition failed: ${' attempted to add a method'.repeat(8)}`;
    const summary = summarizeRun(
      [makeNodeResult({ status: 'failed', message: reason, process: makeTargetProcess({ serverId: 's2', pid: 8902, serverName: '192.168.1.102' }) })],
      false,
    );
    const text = formatResultText(summary, true);
    expect(text).toContain(reason);
    expect(text).toContain('完整输出见下方日志');
    expect(text).not.toContain('…');
  });

  it('结果条：被中止', () => {
    const summary = summarizeRun([makeNodeResult({ status: 'ok' })], true);
    expect(formatResultText(summary, true)).toContain('已中止');
    expect(resultToneOf(summary)).toBe('info');
  });

  it('节点状态文案与状态点', () => {
    expect(formatNodeState(makeNode({ status: 'pending' }))).toBe('待执行');
    expect(formatNodeState(makeNode({ status: 'running' }))).toBe('执行中');
    expect(formatNodeState(makeNode({ status: 'ok', classLoaderHash: '18b4aac2' }))).toBe('成功 · 18b4aac2');
    expect(formatNodeState(makeNode({ status: 'skipped' }))).toBe('未执行');
    expect(formatNodeState(makeNode({ status: 'failed', message: 'boom' }))).toBe('失败 · boom');
    expect(nodeStateToneOf('ok')).toBe('ok');
    expect(nodeStateToneOf('failed')).toBe('fail');
    expect(nodeStateToneOf('running')).toBe('run');
    expect(nodeStateToneOf('skipped')).toBe('skip');
    expect(nodeStateToneOf('pending')).toBe('idle');
  });

  it('服务器汇总：没匹配到进程、全部成功、部分失败', () => {
    expect(serverStateOf([])).toEqual({ tone: 'warn', label: '没有匹配的进程' });
    expect(serverStateOf([makeNode({ status: 'ok' }), makeNode({ status: 'ok' })])).toEqual({
      tone: 'ok',
      label: '全部成功',
    });
    const mixed = serverStateOf([
      makeNode({ status: 'ok' }),
      makeNode({ status: 'failed' }),
      makeNode({ status: 'skipped' }),
    ]);
    expect(mixed.tone).toBe('danger');
    expect(mixed.label).toContain('1 个失败');
    expect(mixed.label).toContain('1 个未执行');
  });

  it('勾选统计：几台服务器、几个节点', () => {
    const nodes = [
      makeNode({ target: makeTargetProcess({ serverId: 's1' }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's1', pid: 2 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2' }) }),
    ];
    expect(selectionSummaryOf(nodes)).toBe('2 台服务器，3 个节点');
  });

  it('日志时间：时:分:秒', () => {
    const date = new Date(2026, 11, 2, 9, 5, 3);
    expect(formatLogTime(date.getTime())).toBe('09:05:03');
  });

  it('进程启动时间：把 ps 的 lstart 压成「启动 11-28 09:12」', () => {
    expect(formatStartedAt('Sat Nov 28 09:12:10 2026')).toBe('启动 11-28 09:12');
    // 1 到 9 号在某些 locale 下只占一位，解析不能按固定宽度切
    expect(formatStartedAt('Sat Nov  7 21:04:38 2026')).toBe('启动 11-7 21:04');
  });

  it('启动时间认不出来时原样返回，不做猜测', () => {
    expect(formatStartedAt('')).toBe('');
    expect(formatStartedAt('昨天')).toBe('昨天');
  });
});
