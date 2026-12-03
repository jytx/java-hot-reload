/**
 * @file ledger-view 的单测：按服务器分组节点结果、记录视图带齐界面要用的文案
 *
 * 时间相关的断言固定时区（TZ=Asia/Shanghai）后用绝对时间戳比对。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildRecordView,
  formatClassCount,
  groupNodesByServer,
  shortServerLabel,
  skipReasonText,
} from '../../src/components/ledger/ledger-view';
import { makeLedgerRecord, makeNodeResult, makeTargetProcess } from '../helpers';

/** 2026-12-02 10:21:03（东八区）对应的毫秒时间戳 */
const AT = Date.UTC(2026, 11, 2, 2, 21, 3);

const ORIGINAL_TZ = process.env.TZ;

beforeAll(() => {
  process.env.TZ = 'Asia/Shanghai';
});

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

/** 造一条含 5 个节点的记录：3 成功、1 失败、1 未执行，分属两台服务器 */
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

describe('界面上的格式化', () => {
  it('class 数量的文案', () => {
    expect(formatClassCount(3)).toBe('3 个 class');
    expect(formatClassCount(1)).toBe('1 个 class');
    expect(formatClassCount(0)).toBe('0 个 class');
  });

  it('服务器短名：IPv4 取最后一段，其它名称原样', () => {
    expect(shortServerLabel('192.168.1.101')).toBe('101');
    expect(shortServerLabel('测试服务器')).toBe('测试服务器');
    expect(shortServerLabel('srv-1')).toBe('srv-1');
    expect(shortServerLabel('1.2.3')).toBe('1.2.3');
  });

  it('未执行节点的原因去掉重复的「，已跳过」尾巴', () => {
    expect(skipReasonText('该服务器上传失败，已跳过')).toBe('该服务器上传失败');
    expect(skipReasonText('其它原因')).toBe('其它原因');
    expect(skipReasonText('')).toBe('');
  });
});

describe('按服务器汇总节点结果', () => {
  it('服务器按首次出现的顺序分组，节点保持原顺序', () => {
    const servers = groupNodesByServer(makeMixedRecord().nodes);
    expect(servers).toHaveLength(2);
    expect(servers[0].serverId).toBe('s1');
    expect(servers[0].serverLabel).toBe('101');
    expect(servers[0].nodes.map((node) => node.pid)).toEqual([31012, 31055]);
    expect(servers[1].serverId).toBe('s2');
    expect(servers[1].serverLabel).toBe('102');
    expect(servers[1].nodes.map((node) => node.statusText)).toEqual(['成功', '失败', '未执行']);
  });

  it('节点带状态说明与色调，失败节点保留原因', () => {
    const servers = groupNodesByServer(makeMixedRecord().nodes);
    expect(servers[0].nodes[0].tone).toBe('ok');
    expect(servers[1].nodes[1].tone).toBe('danger');
    expect(servers[1].nodes[1].message).toContain('attempted to add a method');
    expect(servers[1].nodes[2].tone).toBe('faint');
  });

  it('短名撞车时改用全名，分得清是哪台机器', () => {
    const servers = groupNodesByServer([
      makeNodeResult({ process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31012 }) }),
      makeNodeResult({ process: makeTargetProcess({ serverId: 's2', serverName: '10.1.2.101', pid: 8871 }) }),
    ]);
    expect(servers.map((server) => server.serverLabel)).toEqual(['192.168.1.101', '10.1.2.101']);
    // 节点上的短名也跟着改
    expect(servers[0].nodes[0].serverLabel).toBe('192.168.1.101');
  });

  it('没有节点时没有分组', () => {
    expect(groupNodesByServer([])).toEqual([]);
  });
});

describe('记录视图', () => {
  it('带齐时间、耗时、class 数与成功率', () => {
    const view = buildRecordView(makeMixedRecord());
    expect(view.timeText).toBe('12-02 10:21');
    expect(view.durationText).toBe('38 秒');
    expect(view.classCountText).toBe('2 个 class');
    expect(view.successText).toBe('成功 3/5（60%）');
    expect(view.record.id).toBe('ledger-mixed');
    // 有失败节点：是失败即停，不是被中止
    expect(view.aborted).toBe(false);
  });

  it('被中止的运行在视图里标出来', () => {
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
    expect(buildRecordView(aborted).aborted).toBe(true);
  });
});
