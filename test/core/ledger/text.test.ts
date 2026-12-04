/**
 * @file 台账复制文本（src/core/ledger/text.ts）的单测：单条记录、未发布清单、删除确认与差异段落
 *
 * 时间相关的断言固定时区（TZ=Asia/Shanghai）后用绝对时间戳比对，
 * 免得在不同机器上跑出不同的期望值。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatDeleteConfirm, formatRecordText, formatUnreleasedList } from '../../../src/core/ledger/text';
import { makeLedgerRecord, makeNodeResult, makeTargetProcess } from '../../helpers';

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

  it('记了差异的记录把差异一并写进文本：按类分节，列出增删行', () => {
    const record = makeLedgerRecord({
      at: AT,
      diffs: [
        {
          className: 'com.example.A',
          serverId: 's1',
          serverName: '192.168.1.101',
          pid: 31012,
          error: null,
          lines: [
            { change: 'context', lineNumber: 10, text: '    public long calc() {' },
            { change: 'del', lineNumber: 11, text: '        return price;' },
            { change: 'add', lineNumber: 11, text: '        return price * 2;' },
          ],
        },
      ],
    });
    const text = formatRecordText(record);
    expect(text).toContain('差异：');
    expect(text).toContain('类 com.example.A');
    expect(text).toContain('192.168.1.101 / PID 31012');
    // 行号右对齐，正则不看对齐只看内容
    expect(text).toMatch(/-\s+11\s+return price;/);
    expect(text).toMatch(/\+\s+11\s+return price \* 2;/);
  });

  it('取差异失败的原因也写进文本，不当成没有差异', () => {
    const record = makeLedgerRecord({
      at: AT,
      diffs: [
        {
          className: 'com.example.A',
          serverId: 's2',
          serverName: '192.168.1.102',
          pid: 8902,
          error: '连接超时',
          lines: [],
        },
      ],
    });
    const text = formatRecordText(record);
    expect(text).toContain('取差异失败：连接超时');
  });

  it('没记差异的记录文本里没有差异段落', () => {
    expect(formatRecordText(makeMixedRecord())).not.toContain('差异：');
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
