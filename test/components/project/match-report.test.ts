/**
 * @file 项目页「测试匹配」纯函数测试：按特征筛选进程、属主校验、生成每台服务器的匹配报告、结论是否过期
 */
import { describe, expect, it } from 'vitest';
import type { ProbeProcess, ProbeResult } from '../../../src/types/probe';
import {
  buildServerMatchReport,
  isMatchRecordStale,
  matchByPattern,
  type ModuleMatchRecord,
} from '../../../src/components/project/match-report';
import { makeProbeProcess } from '../../helpers';

/** Arthas 自身进程：命令行里带着目标类名，很容易被 java.*<模块> 误匹配 */
const ARTHAS_PROCESS: ProbeProcess = makeProbeProcess({
  pid: 31200,
  user: 'root',
  command:
    'java -jar /app/arthas/arthas-boot.jar --select 31012 -c retransform -c 18b4aac2 ' +
    '/tmp/hotdeploy/SaleOrderService/SaleOrderService.class',
});

/** 一台机器上的三个 java 进程：两个 demo-order，一个 demo-base（属主都是 app） */
const PROCESSES: ProbeProcess[] = [
  makeProbeProcess({ pid: 31012, command: 'java -Xms512m -jar /app/demo/demo-order.jar' }),
  makeProbeProcess({ pid: 31055, command: 'java -jar /app/demo-2/demo-order.jar' }),
  makeProbeProcess({ pid: 22031, command: 'java -jar /app/base/demo-base.jar' }),
  ARTHAS_PROCESS,
];

/** 构造一份成功的探测结果 */
const okResult = (processes: readonly ProbeProcess[]): ProbeResult => ({
  ok: true,
  processes: [...processes],
  env: {
    javaVersion: '1.8.0_332',
    arthasVersions: ['3.7.3'],
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
});

describe('matchByPattern', () => {
  it('按特征筛出匹配的进程', () => {
    const outcome = matchByPattern(PROCESSES, 'java.*demo-order');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.matched.map((item) => item.pid)).toEqual([31012, 31055]);
  });

  it('Arthas 自身进程不算目标进程', () => {
    const outcome = matchByPattern(PROCESSES, 'java.*');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.matched.map((item) => item.pid)).not.toContain(31200);
  });

  it('特征为空时给出原因，不抛异常', () => {
    const outcome = matchByPattern(PROCESSES, '   ');
    expect(outcome).toEqual({ ok: false, error: '进程特征不能为空' });
  });

  it('特征不是合法正则时给出原因，不抛异常', () => {
    const outcome = matchByPattern(PROCESSES, 'java.*(');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error).toContain('进程特征不是合法的正则表达式');
  });

  it('没有匹配到时是空列表而不是失败', () => {
    const outcome = matchByPattern(PROCESSES, 'java.*demo-interface');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.matched).toEqual([]);
  });
});

describe('buildServerMatchReport', () => {
  const rootServer = { id: 's1', name: '192.168.1.101', username: 'root' };

  it('探测失败时是 failed 报告，带上原因', () => {
    const report = buildServerMatchReport(rootServer, { ok: false, error: '连接超时' }, 'java.*demo-order');
    expect(report.status).toBe('failed');
    expect(report.error).toBe('连接超时');
    expect(report.matched).toEqual([]);
    expect(report.javaProcesses).toEqual([]);
  });

  it('报告里记着测试时用的进程特征', () => {
    const report = buildServerMatchReport(rootServer, okResult(PROCESSES), 'java.*demo-order');
    expect(report.pattern).toBe('java.*demo-order');
  });

  it('匹配到进程时是 matched 报告，并带上该机的全部 java 进程', () => {
    const report = buildServerMatchReport(rootServer, okResult(PROCESSES), 'java.*demo-order');
    expect(report.status).toBe('matched');
    expect(report.error).toBe('');
    expect(report.matched).toHaveLength(2);
    expect(report.attachable).toHaveLength(2);
    expect(report.blocked).toEqual([]);
    expect(report.javaProcesses).toHaveLength(4);
  });

  it('一个都没匹配上时是 unmatched 报告，并带上该机的 java 进程供用户修正特征', () => {
    const report = buildServerMatchReport(rootServer, okResult(PROCESSES), 'java.*demo-interface');
    expect(report.status).toBe('unmatched');
    expect(report.matched).toEqual([]);
    expect(report.javaProcesses.map((item) => item.pid)).toEqual([31012, 31055, 22031, 31200]);
  });

  it('特征非法时是 failed 报告，但仍把该机的 java 进程带出来', () => {
    const report = buildServerMatchReport(rootServer, okResult(PROCESSES), 'java.*(');
    expect(report.status).toBe('failed');
    expect(report.error).toContain('进程特征不是合法的正则表达式');
    expect(report.javaProcesses).toHaveLength(4);
  });

  it('属主不对的进程要标出来：登录用户既不是 root 也不是属主时 attach 不了', () => {
    const report = buildServerMatchReport(
      { id: 's1', name: '192.168.1.101', username: 'someone' },
      okResult(PROCESSES),
      'java.*demo-order',
    );
    expect(report.status).toBe('blocked');
    expect(report.matched).toHaveLength(2);
    expect(report.attachable).toHaveLength(0);
    expect(report.blocked).toHaveLength(2);
    expect(report.blocked[0]?.reason).toContain('无法 attach');
    expect(report.blocked[0]?.proc.pid).toBe(31012);
  });

  it('登录用户就是属主时可以 attach', () => {
    const report = buildServerMatchReport(
      { id: 's1', name: '192.168.1.101', username: 'app' },
      okResult(PROCESSES),
      'java.*demo-order',
    );
    expect(report.status).toBe('matched');
    expect(report.attachable).toHaveLength(2);
    expect(report.blocked).toHaveLength(0);
  });

  it('部分进程属主不对时：能 attach 的仍算可用，attach 不了的单独列出', () => {
    const mixed: ProbeProcess[] = [
      makeProbeProcess({ pid: 31012, user: 'app', command: 'java -jar /app/demo/demo-order.jar' }),
      makeProbeProcess({ pid: 31055, user: 'other', command: 'java -jar /app/demo-2/demo-order.jar' }),
    ];
    const report = buildServerMatchReport(
      { id: 's1', name: '192.168.1.101', username: 'app' },
      okResult(mixed),
      'java.*demo-order',
    );
    expect(report.status).toBe('matched');
    expect(report.attachable.map((item) => item.pid)).toEqual([31012]);
    expect(report.blocked.map((item) => item.proc.pid)).toEqual([31055]);
  });
});

describe('isMatchRecordStale', () => {
  const record: ModuleMatchRecord = {
    pattern: 'java.*demo-order',
    serverIds: ['s1'],
    reports: [],
  };

  it('特征与勾选都没动时不算过期', () => {
    expect(isMatchRecordStale(record, 'java.*demo-order', ['s1'])).toBe(false);
    expect(isMatchRecordStale(record, '  java.*demo-order  ', ['s1'])).toBe(false);
  });

  it('改了进程特征就过期', () => {
    expect(isMatchRecordStale(record, 'java.*别的', ['s1'])).toBe(true);
  });

  it('改了勾选的服务器就过期', () => {
    expect(isMatchRecordStale(record, 'java.*demo-order', ['s1', 's2'])).toBe(true);
    expect(isMatchRecordStale(record, 'java.*demo-order', ['s2'])).toBe(true);
    expect(isMatchRecordStale(record, 'java.*demo-order', [])).toBe(true);
  });
});
