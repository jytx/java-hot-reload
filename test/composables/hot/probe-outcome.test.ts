/**
 * @file 探测结果归并（纯函数）的测试：连不上的标 error、按进程特征筛节点、正则不合法整台标 error
 */
import { describe, expect, it } from 'vitest';
import { mergeProbeOutcomes, type ServerOutcome } from '../../../src/composables/hot/probe-outcome';
import { ENV, PROCESSES } from '../use-hot-run.fixture';
import { makeServer } from '../../helpers';
import type { ProbeResult } from '../../../src/types/probe';

const S1 = makeServer({ id: 's1', name: 'demo-1' });
const S2 = makeServer({ id: 's2', name: 'demo-2' });
const ok: ProbeResult = { ok: true, processes: PROCESSES, env: ENV };

describe('归并探测结果', () => {
  it('探测成功的服务器按进程特征筛出节点，默认全选、待执行', () => {
    const merged = mergeProbeOutcomes([{ server: S1, result: ok }], 'java.*demo-order');
    expect(merged.probes).toEqual([
      { serverId: 's1', status: 'ok', error: null, env: ENV, processes: PROCESSES },
    ]);
    expect(merged.nodes.map((node) => node.target)).toEqual([
      expect.objectContaining({ serverId: 's1', serverName: 'demo-1', pid: 31012 }),
      expect.objectContaining({ serverId: 's1', serverName: 'demo-1', pid: 31055 }),
    ]);
    expect(merged.nodes.every((node) => node.selected && node.status === 'pending')).toBe(true);
  });

  it('探测失败的服务器标为 error 并带上原因，不产生节点', () => {
    const merged = mergeProbeOutcomes(
      [{ server: S1, result: { ok: false, error: '连接超时' } }],
      'java.*demo-order',
    );
    expect(merged.probes).toEqual([
      { serverId: 's1', status: 'error', error: '连接超时', env: null, processes: [] },
    ]);
    expect(merged.nodes).toEqual([]);
  });

  it('进程特征不是合法正则时整台服务器标 error，原因就是正则的错误信息', () => {
    const merged = mergeProbeOutcomes([{ server: S1, result: ok }], 'java.*demo-(order');
    expect(merged.probes[0]?.status).toBe('error');
    expect(merged.probes[0]?.env).toEqual(ENV);
    expect(merged.probes[0]?.error).not.toBe('');
    expect(merged.nodes).toEqual([]);
  });

  it('多台服务器各归各的，顺序与传入的一致', () => {
    const outcomes: ServerOutcome[] = [
      { server: S1, result: { ok: false, error: '断开' } },
      { server: S2, result: ok },
    ];
    const merged = mergeProbeOutcomes(outcomes, 'java.*demo-base');
    expect(merged.probes.map((probe) => [probe.serverId, probe.status])).toEqual([
      ['s1', 'error'],
      ['s2', 'ok'],
    ]);
    expect(merged.nodes.map((node) => node.target.pid)).toEqual([22031]);
  });
});
