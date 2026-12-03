/**
 * @file event-bridge 测试：preload 侧派发的事件能被渲染层 hot-client 按契约形状收到（跨边界的一致性）
 */
import { describe, expect, it } from 'vitest';
import { EVENTS, emitLog, emitNode, emitDownload } from '../../public/host/event-bridge.js';
import { onDownloadProgress, onRunLog, onRunNode } from '../../src/services/hot-client';
import type { DownloadEvent, RunLogEvent, RunNodeEvent } from '../../src/types/run';
import { makeNodeResult } from '../helpers';

describe('event-bridge → hot-client', () => {
  it('事件名固定为 hr:log / hr:node / hr:download', () => {
    expect(EVENTS).toEqual({ LOG: 'hr:log', NODE: 'hr:node', DOWNLOAD: 'hr:download' });
  });

  it('emitLog：渲染层收到 { buildId, line: { time, level, text } }', () => {
    const seen: RunLogEvent[] = [];
    const off = onRunLog((event) => seen.push(event));
    const before = Date.now();
    emitLog('build-1', 'info', '开始编译');
    const after = Date.now();
    off();
    expect(seen).toHaveLength(1);
    expect(seen[0].buildId).toBe('build-1');
    expect(seen[0].line).toEqual({ time: expect.any(Number), level: 'info', text: '开始编译' });
    expect(seen[0].line.time).toBeGreaterThanOrEqual(before);
    expect(seen[0].line.time).toBeLessThanOrEqual(after);
  });

  it('emitNode：渲染层收到 { buildId, node }，node 原样带过', () => {
    const seen: RunNodeEvent[] = [];
    const off = onRunNode((event) => seen.push(event));
    const node = makeNodeResult({ status: 'running', classLoaderHash: null, message: '' });
    emitNode('build-1', node);
    off();
    expect(seen).toEqual([{ buildId: 'build-1', node }]);
  });

  it('emitDownload：渲染层收到 DownloadEvent 的全部字段', () => {
    const seen: DownloadEvent[] = [];
    const off = onDownloadProgress((event) => seen.push(event));
    const progress: DownloadEvent = {
      version: '3.7.3',
      received: 1024,
      total: 2048,
      done: false,
      error: null,
      stage: 'download',
      serverId: null,
      serverName: null,
      mirror: 'aliyun',
    };
    emitDownload(progress);
    off();
    expect(seen).toEqual([progress]);
  });

  it('只有 preload 派发的事件名会被收到：别的 CustomEvent 不串进来', () => {
    const seen: RunLogEvent[] = [];
    const off = onRunLog((event) => seen.push(event));
    document.dispatchEvent(new CustomEvent('srp:log', { detail: { serverId: 'x', text: 'y', time: 1 } }));
    off();
    expect(seen).toEqual([]);
  });
});
