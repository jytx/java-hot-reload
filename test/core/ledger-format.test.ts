/**
 * @file ledger-format 的单测：时间 / 耗时 / 数量文案、节点结果汇总与成功率、排序筛选、复制文本
 *
 * 时间相关的断言固定时区（TZ=Asia/Shanghai）后用绝对时间戳比对，
 * 免得在不同机器上跑出不同的期望值。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  countNodeStatuses,
  filterRecords,
  formatDeleteConfirm,
  formatDuration,
  formatFullTime,
  formatRecordText,
  formatRecordTime,
  formatSuccess,
  formatUnreleasedList,
  isAbortedRun,
  nodeStatusText,
  nodeStatusTone,
  sortRecordsByTimeDesc,
  successRate,
} from '../../src/core/ledger-format';
import { makeLedgerRecord, makeNodeResult, makeTargetProcess } from '../helpers';

/** 2026-12-02 10:21:03（东八区）对应的毫秒时间戳 */
const AT = Date.UTC(2026, 11, 2, 2, 21, 3);
/** 2026-12-01 18:03:11（东八区） */
const AT_OLDER = Date.UTC(2026, 11, 1, 10, 3, 11);

const ORIGINAL_TZ = process.env.TZ;

beforeAll(() => {
  // 运行时改 TZ 立即生效（Node 会在下次取本地时间时重算时区），跑完恢复原值
  process.env.TZ = 'Asia/Shanghai';
});

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

/** 造一条含 5 个节点的记录：3 成功、1 失败、1 未执行（没轮到） */
const makeMixedRecord = () =>
  makeLedgerRecord({
    id: 'ledger-mixed',
    at: AT,
    nodes: [
      makeNodeResult({ process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31012 }) }),
      makeNodeResult({
        process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31055 }),
        message: 'retransform success, size: 3, classes:',
      }),
      makeNodeResult({
        process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8871 }),
        message: 'retransform success, size: 3, classes:',
      }),
      makeNodeResult({
        process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8902 }),
        status: 'failed',
        classLoaderHash: null,
        message: 'retransform error! attempted to add a method',
      }),
      makeNodeResult({
        process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8933 }),
        status: 'skipped',
        classLoaderHash: null,
        message: '',
      }),
    ],
  });

describe('时间与耗时的文案', () => {
  it('记录时间显示为「月-日 时:分」，非法时间戳给占位符', () => {
    expect(formatRecordTime(AT)).toBe('12-02 10:21');
    expect(formatRecordTime(0)).toBe('—');
    expect(formatRecordTime(Number.NaN)).toBe('—');
    expect(formatRecordTime(-1)).toBe('—');
  });

  it('复制用的完整时间带年与秒', () => {
    expect(formatFullTime(AT)).toBe('2026-12-02 10:21:03');
    expect(formatFullTime(0)).toBe('时间未知');
  });

  it('耗时：整秒不带小数，不足一秒用毫秒，非法值给占位符', () => {
    expect(formatDuration(38000)).toBe('38 秒');
    expect(formatDuration(12500)).toBe('12.5 秒');
    expect(formatDuration(860)).toBe('860 毫秒');
    expect(formatDuration(0)).toBe('0 毫秒');
    expect(formatDuration(-5)).toBe('—');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('—');
  });

});

describe('节点状态', () => {
  it('状态的中文说明与色调', () => {
    expect(nodeStatusText('ok')).toBe('成功');
    expect(nodeStatusText('failed')).toBe('失败');
    expect(nodeStatusText('skipped')).toBe('未执行');
    expect(nodeStatusText('running')).toBe('执行中');
    expect(nodeStatusText('pending')).toBe('待执行');
    expect(nodeStatusTone('ok')).toBe('ok');
    expect(nodeStatusTone('failed')).toBe('danger');
    expect(nodeStatusTone('skipped')).toBe('faint');
    expect(nodeStatusTone('running')).toBe('info');
    expect(nodeStatusTone('pending')).toBe('muted');
  });

  it('计数：未执行的节点按「有没有原因」分成两类', () => {
    const counts = countNodeStatuses(makeMixedRecord().nodes);
    expect(counts.total).toBe(5);
    expect(counts.ok).toBe(3);
    expect(counts.failed).toBe(1);
    // 没轮到执行（没有原因说明）
    expect(counts.notReached).toBe(1);
    // 有原因说明的未执行（如上传失败）
    expect(counts.skippedWithReason).toBe(0);
  });

  it('成功率：成功数除以全部节点数（未执行也占分母）', () => {
    expect(successRate(countNodeStatuses(makeMixedRecord().nodes))).toBeCloseTo(0.6);
    expect(successRate(countNodeStatuses([]))).toBeNull();
  });

  it('成功率的文案', () => {
    expect(formatSuccess(countNodeStatuses(makeMixedRecord().nodes))).toBe('成功 3/5（60%）');
    expect(formatSuccess(countNodeStatuses([]))).toBe('无节点');
  });

  it('上传失败的节点计入分母：不能显示成「成功 1/1（100%）」', () => {
    const record = makeLedgerRecord({
      nodes: [
        makeNodeResult({ process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31012 }) }),
        makeNodeResult({
          process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8871 }),
          status: 'skipped',
          classLoaderHash: null,
          message: '该服务器上传失败，已跳过',
        }),
      ],
    });
    const counts = countNodeStatuses(record.nodes);
    expect(counts.skippedWithReason).toBe(1);
    expect(counts.notReached).toBe(0);
    expect(formatSuccess(counts)).toBe('成功 1/2（50%）');
  });

  it('被中止的运行：有没轮到的节点、又没有失败节点', () => {
    const aborted = makeLedgerRecord({
      nodes: [
        makeNodeResult({ process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31012 }) }),
        makeNodeResult({ process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8871 }) }),
        makeNodeResult({
          process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8902 }),
          status: 'skipped',
          classLoaderHash: null,
          message: '',
        }),
      ],
    });
    expect(isAbortedRun(countNodeStatuses(aborted.nodes))).toBe(true);
    // 失败即停：有失败节点，不算中止
    expect(isAbortedRun(countNodeStatuses(makeMixedRecord().nodes))).toBe(false);
    // 全部跑完：没有没轮到的节点，不算中止
    expect(isAbortedRun(countNodeStatuses([makeNodeResult({})]))).toBe(false);
  });
});

describe('排序与筛选', () => {
  const older = makeLedgerRecord({ id: 'older', at: AT_OLDER });
  const newer = makeLedgerRecord({ id: 'newer', at: AT });

  it('按时间倒序，新的在前，且不改入参', () => {
    const input = [older, newer];
    const sorted = sortRecordsByTimeDesc(input);
    expect(sorted.map((record) => record.id)).toEqual(['newer', 'older']);
    expect(input.map((record) => record.id)).toEqual(['older', 'newer']);
  });

  it('「仅看未发布」过滤掉已发布的记录；不筛选时返回全部', () => {
    const released = makeLedgerRecord({ id: 'released', at: AT, released: true });
    const records = [older, newer, released];
    expect(filterRecords(records, true, []).map((record) => record.id)).toEqual(['older', 'newer']);
    expect(filterRecords(records, false, [])).toHaveLength(3);
    expect(filterRecords(records, false, [])).not.toBe(records);
  });

  it('keepReleasedIds 里的已发布记录仍留在列表里（标记后行不移动，避免连点误标下一条）', () => {
    const released = makeLedgerRecord({ id: 'released', at: AT, released: true });
    const records = [older, newer, released];
    expect(filterRecords(records, true, ['released']).map((record) => record.id)).toEqual([
      'older',
      'newer',
      'released',
    ]);
    // 不筛选时保留名单不起作用
    expect(filterRecords(records, false, ['released'])).toHaveLength(3);
  });
});

describe('复制到剪贴板的文本', () => {
  it('单条记录的可读文本含时间、项目、类、产物、耗时、节点与成功率', () => {
    const text = formatRecordText(makeMixedRecord());
    expect(text).toContain('热更新记录 2026-12-02 10:21:03');
    expect(text).toContain('项目：DemoProject / demo-order');
    expect(text).toContain('类：com.example.demo.order.service.SaleOrderService');
    expect(text).toContain('产物：SaleOrderService.class、SaleOrderService$1.class（共 2 个）');
    expect(text).toContain('耗时：38 秒');
    expect(text).toContain('节点：');
    expect(text).toContain('192.168.1.101 / PID 31012 成功（classLoaderHash 18b4aac2）');
    expect(text).toContain('192.168.1.102 / PID 8902 失败：retransform error! attempted to add a method');
    expect(text).toContain('192.168.1.102 / PID 8933 未执行');
    expect(text).toContain('成功率：成功 3/5（60%）');
    expect(text).toContain('状态：未发布');
    // 成功节点的 Arthas 原始输出不写进清单
    expect(text).not.toContain('retransform success, size: 3, classes:');
  });

  it('没有产物、没有节点时各有说明', () => {
    const empty = makeLedgerRecord({ classFiles: [], nodes: [] });
    const text = formatRecordText(empty);
    expect(text).toContain('产物：（无产物记录）');
    expect(text).toContain('（没有节点记录）');
    expect(text).toContain('成功率：无节点');
  });

  it('被中止的运行在文本里写明', () => {
    const aborted = makeLedgerRecord({
      nodes: [
        makeNodeResult({ process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31012 }) }),
        makeNodeResult({
          process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8902 }),
          status: 'skipped',
          classLoaderHash: null,
          message: '',
        }),
      ],
    });
    expect(formatRecordText(aborted)).toContain('本次运行：被中止（未执行完）');
  });

  it('已发布的记录在文本里标为已发布', () => {
    const text = formatRecordText(makeLedgerRecord({ released: true }));
    expect(text).toContain('状态：已发布');
  });

  it('未发布清单：新的在前，已发布的不在其中', () => {
    const records = [
      makeLedgerRecord({ id: 'a', at: AT_OLDER, classNames: ['com.example.A'] }),
      makeLedgerRecord({ id: 'b', at: AT, classNames: ['com.example.B'] }),
      makeLedgerRecord({ id: 'c', at: AT, classNames: ['com.example.C'], released: true }),
    ];
    const text = formatUnreleasedList(records);
    expect(text.split('\n')[0]).toBe('未发布热更新清单（共 2 条）');
    expect(text).toContain('com.example.A');
    expect(text).toContain('com.example.B');
    expect(text).not.toContain('com.example.C');
    // 新的在前：A 在 B 之后
    expect(text.indexOf('com.example.B')).toBeLessThan(text.indexOf('com.example.A'));
  });

  it('没有未发布记录时给出说明', () => {
    const text = formatUnreleasedList([makeLedgerRecord({ released: true })]);
    expect(text).toBe('未发布热更新清单（共 0 条）\n（没有未发布的热更新记录）');
  });
});

describe('删除记录的确认文案', () => {
  it('带上时间、项目与模块、类与涉及的服务器，同一个类多次热更也能分辨', () => {
    const message = formatDeleteConfirm(makeMixedRecord());
    expect(message).toContain('12-02 10:21');
    expect(message).toContain('DemoProject / demo-order');
    expect(message).toContain('com.example.demo.order.service.SaleOrderService');
    expect(message).toContain('192.168.1.101');
    expect(message).toContain('192.168.1.102');
    expect(message).toContain('删除后无法恢复');
  });

  it('没有节点记录时说明白', () => {
    const message = formatDeleteConfirm(makeLedgerRecord({ nodes: [] }));
    expect(message).toContain('没有节点记录');
  });
});
