/**
 * @file 热更新页台账写入的测试：一轮执行结束后落库的内容（含本次记下的差异）
 *
 * 执行流程本身在 use-hot-run-execute.test.ts；这里只盯台账这一件事。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useHotRun } from '../../src/composables/useHotRun';
import { useConfig } from '../../src/composables/useConfig';
import { makeServer } from '../helpers';
import { installHotHost, makePrepareResult, submitAndProbe, SAMPLE, type HotHostMock } from './use-hot-run.fixture';

let host: HotHostMock;

beforeEach(() => {
  useHotRun().reset();
  host = installHotHost();
});

afterEach(() => {
  useHotRun().dispose();
  useHotRun().reset();
});

describe('台账', () => {
  it('台账里记下本次的差异（行级）：确认执行后跟着落库', async () => {
    useConfig().saveServers([
      makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: '生产', compareBeforeApply: true }),
    ]);
    host.prepare.mockImplementation(async (req) => ({
      ...makePrepareResult(),
      buildId: req.buildId,
      diffs: [
        {
          className: 'com.example.demo.order.service.SaleOrderService',
          serverId: 's1',
          serverName: '192.168.1.101',
          pid: 31012,
          ok: true,
          error: null,
          oldSource: 'line1\nline2\n',
          newSource: 'line1\nline2X\n',
        },
      ],
    }));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();
    await hot.confirmExecute();

    const ledger = useConfig().ledger.value;
    expect(ledger).toHaveLength(1);
    const diffs = ledger[0]?.diffs ?? [];
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.className).toBe('com.example.demo.order.service.SaleOrderService');
    expect(diffs[0]?.serverName).toBe('192.168.1.101');
    expect(diffs[0]?.pid).toBe(31012);
    // 只留变更块及其上下文，不存整份源码
    expect(diffs[0]?.lines.map((line) => line.change)).toEqual(['context', 'del', 'add']);
    expect(diffs[0]?.lines.map((line) => line.text)).toEqual(['line1', 'line2', 'line2X']);
  });

  it('没开「提交前对比」的服务器取不到差异：台账里没有差异，但记录照常写入', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    const ledger = useConfig().ledger.value;
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.diffs).toEqual([]);
  });
});
