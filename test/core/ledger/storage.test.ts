/**
 * @file 台账落库值的解析测试（运行时边界防御）：src/core/storage.ts 里的 parseLedger
 *
 * 台账是长期累积的数据，落库形态可能有历史版本残留，这里逐项钉住解析时的兜底规则。
 */
import { describe, expect, it } from 'vitest';
import { parseLedger } from '../../../src/core/storage';
import { makeLedgerRecord, makeNodeResult, makeTargetProcess } from '../../helpers';

describe('parseLedger', () => {
  it('非数组输入返回空数组；缺 id 的记录被丢弃', () => {
    expect(parseLedger(null)).toEqual([]);
    const record = makeLedgerRecord({});
    expect(parseLedger([{ ...record, id: '' }, record])).toEqual([record]);
  });

  it('节点结构不合法的被丢弃，所在记录保留', () => {
    const parsed = parseLedger([
      {
        ...makeLedgerRecord({}),
        nodes: [
          makeNodeResult({ status: 'failed' }),
          { status: 'ok' },
          null,
          { ...makeNodeResult({}), process: { ...makeTargetProcess({}), pid: 0 } },
          { ...makeNodeResult({}), process: { ...makeTargetProcess({}), serverId: '' } },
        ],
      },
    ]);
    expect(parsed).toEqual([makeLedgerRecord({ nodes: [makeNodeResult({ status: 'failed' })] })]);
  });

  it('状态认不出来按失败处理；classLoaderHash 非字符串归一为 null；数字字段非法回 0', () => {
    // 脏字段写在普通对象字面量里（不经过 Partial<LedgerRecord> 的类型约束），再交给接受 unknown 的 parseLedger
    const dirty = {
      ...makeLedgerRecord({}),
      at: 'x',
      durationMs: -1,
      released: 'yes',
      classFiles: ['A.class', 7, null],
      nodes: [{ ...makeNodeResult({}), status: 'exploded', classLoaderHash: 99 }],
    };
    const parsed = parseLedger([dirty]);
    expect(parsed[0].at).toBe(0);
    expect(parsed[0].durationMs).toBe(0);
    expect(parsed[0].released).toBe(false);
    expect(parsed[0].classFiles).toEqual(['A.class']);
    expect(parsed[0].nodes[0].status).toBe('failed');
    expect(parsed[0].nodes[0].classLoaderHash).toBeNull();
  });

  it('完整记录原样往返（含失败的节点与 null 的 hash）', () => {
    const ledger = [
      makeLedgerRecord({}),
      makeLedgerRecord({
        id: 'ledger-2',
        released: true,
        nodes: [
          makeNodeResult({}),
          makeNodeResult({ status: 'failed', classLoaderHash: null, message: 'retransform error!' }),
          makeNodeResult({ status: 'skipped', classLoaderHash: null, message: '' }),
        ],
      }),
    ];
    expect(parseLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger);
  });

  it('旧记录只有一个 className 字段：迁进 classNames，一次热更多个文件的新记录原样读出', () => {
    // 旧版本的落库形态（脏字段写在普通对象字面量里，交给接受 unknown 的 parseLedger）
    const legacy = { ...makeLedgerRecord({}), className: 'com.x.A', classNames: undefined };
    expect(parseLedger([legacy])[0].classNames).toEqual(['com.x.A']);
    // 新旧字段都有时以新字段为准；两个都没有时是空列表
    expect(parseLedger([{ ...legacy, classNames: ['com.x.A', 'com.x.B'] }])[0].classNames).toEqual(['com.x.A', 'com.x.B']);
    expect(parseLedger([{ ...makeLedgerRecord({}), classNames: [] }])[0].classNames).toEqual([]);
    expect(parseLedger([{ ...makeLedgerRecord({}), classNames: ['com.x.A', 7, null] }])[0].classNames).toEqual(['com.x.A']);
  });

  it('旧记录没有差异这一项：读出来是空数组，不影响其它字段', () => {
    const legacy = { ...makeLedgerRecord({}), diffs: undefined };
    const parsed = parseLedger([legacy])[0];
    expect(parsed.diffs).toEqual([]);
    expect(parsed.classNames).toEqual(makeLedgerRecord({}).classNames);
  });

  it('差异条目原样往返；缺服务器 id 或类名的条目丢弃', () => {
    const diffs = [
      {
        className: 'com.x.A',
        serverId: 's1',
        serverName: '192.168.1.101',
        pid: 31012,
        error: null,
        lines: [
          { change: 'context' as const, lineNumber: 10, text: '    public long calc() {' },
          { change: 'del' as const, lineNumber: 11, text: '        return price;' },
          { change: 'add' as const, lineNumber: 11, text: '        return price * 2;' },
        ],
      },
    ];
    const parsed = parseLedger([{ ...makeLedgerRecord({}), diffs }])[0];
    expect(parsed.diffs).toEqual(diffs);
    // 缺 serverId 或 className 的差异没法归类，丢掉
    const dirty = parseLedger([
      {
        ...makeLedgerRecord({}),
        diffs: [{ ...diffs[0], serverId: '' }, { ...diffs[0], className: '' }, diffs[0]],
      },
    ])[0];
    expect(dirty.diffs).toEqual([diffs[0]]);
  });

  it('差异行：认不出来的行类型按上下文行处理，行号非法回 0', () => {
    const parsed = parseLedger([
      {
        ...makeLedgerRecord({}),
        diffs: [
          {
            className: 'com.x.A',
            serverId: 's1',
            serverName: 's1',
            pid: 1,
            error: null,
            lines: [{ change: 'exploded', lineNumber: -3, text: 'x' }, 'not-an-object'],
          },
        ],
      },
    ])[0];
    expect(parsed.diffs[0].lines).toEqual([{ change: 'context', lineNumber: 0, text: 'x' }]);
  });
});
