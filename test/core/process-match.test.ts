/**
 * @file 目标进程判定测试：正则筛选、排除 Arthas 自身进程、属主校验、专属端口推导
 */
import { describe, expect, it } from 'vitest';
import {
  isArthasProcess,
  matchProcesses,
  ownerBlockReason,
  deriveTelnetPort,
  toTargetProcess,
} from '../../src/core/process-match';
import { makeProbeProcess } from '../helpers';
import type { ProbeProcess } from '../../src/types/probe';

/** 一台服务器上典型的 java 进程：两个 demo 节点、一个 base 节点、正在跑的 arthas-boot */
const makeTypicalProcesses = (): ProbeProcess[] => [
  makeProbeProcess({ pid: 31012, command: 'java -jar /app/demo/demo-order.jar' }),
  makeProbeProcess({ pid: 31055, command: 'java -Dfile.encoding=UTF-8 -jar /app/demo-2/demo-order.jar --spring.profiles.active=test' }),
  makeProbeProcess({ pid: 8871, user: 'base', command: 'java -jar /app/base/demo-base.jar' }),
  makeProbeProcess({
    pid: 40001,
    user: 'root',
    command:
      'java -jar /app/arthas/arthas-boot.jar --use-version 3.7.3 --select 31012 --telnet-port 51012 --http-port -1 -c sc -d com.example.demo.order.service.SaleOrderService',
  }),
];

describe('isArthasProcess', () => {
  it('识别 arthas-boot / arthas-client / arthas-core 与独立反编译入口', () => {
    expect(isArthasProcess('java -jar /app/arthas/arthas-boot.jar --select 31012')).toBe(true);
    expect(isArthasProcess('java -jar /home/app/arthas/arthas-client.jar 127.0.0.1 3658')).toBe(true);
    expect(isArthasProcess('java -cp /home/app/.arthas/lib/3.7.3/arthas/arthas-core.jar:/tmp/hotdeploy/A-1 HrDecompile /tmp/hotdeploy/A-1/A.class')).toBe(true);
  });

  it('业务进程不算 Arthas 进程，哪怕命令行里带着类名或 arthas 字样以外的词', () => {
    expect(isArthasProcess('java -jar /app/demo/demo-order.jar')).toBe(false);
    expect(isArthasProcess('java -jar /app/arthas-app/foo.jar')).toBe(false);
    expect(isArthasProcess('/usr/bin/java com.example.demo.Main')).toBe(false);
  });
});

describe('matchProcesses', () => {
  it('对完整命令行做正则匹配，保持输入顺序', () => {
    const matched = matchProcesses(makeTypicalProcesses(), 'java.*demo-order');
    expect(matched.map((item) => item.pid)).toEqual([31012, 31055]);
  });

  it('排除 Arthas 自身进程：它的命令行带着目标类名，不能被当成目标节点', () => {
    // 特征宽松到能匹配 arthas-boot 的命令行（含 com.example.demo），结果里也不能出现它
    const matched = matchProcesses(makeTypicalProcesses(), 'java.*demo.order');
    expect(matched.map((item) => item.pid)).not.toContain(40001);
    const loose = matchProcesses(makeTypicalProcesses(), 'java');
    expect(loose.map((item) => item.pid)).toEqual([31012, 31055, 8871]);
  });

  it('没有匹配时返回空数组，不改入参', () => {
    const processes = makeTypicalProcesses();
    const snapshot = JSON.stringify(processes);
    expect(matchProcesses(processes, 'nginx')).toEqual([]);
    expect(JSON.stringify(processes)).toBe(snapshot);
  });

  it('进程特征不是合法正则时抛出带说明的错误', () => {
    expect(() => matchProcesses(makeTypicalProcesses(), '(')).toThrowError('进程特征不是合法的正则表达式');
  });
});

describe('ownerBlockReason', () => {
  it('root 可以 attach 任意用户的进程', () => {
    expect(ownerBlockReason('root', makeProbeProcess({ user: 'app' }))).toBeNull();
  });

  it('普通用户可以 attach 自己启动的进程', () => {
    expect(ownerBlockReason('app', makeProbeProcess({ user: 'app' }))).toBeNull();
  });

  it('既不是 root 也不是属主时给出原因', () => {
    const reason = ownerBlockReason('dev', makeProbeProcess({ pid: 31012, user: 'app' }));
    expect(reason).toBe('登录用户 dev 既不是 root，也不是进程 31012 的属主 app，无法 attach');
  });
});

describe('deriveTelnetPort', () => {
  it('20000 + pid % 45000：同一 pid 每次得到同一端口', () => {
    // pid 小于模数时取模不变，端口就是 20000 + pid
    expect(deriveTelnetPort(31012)).toBe(51012);
    expect(deriveTelnetPort(31055)).toBe(51055);
    expect(deriveTelnetPort(8871)).toBe(28871);
    // 同一 pid 两次得到同一端口：下次热更能复用已 attach 的连接
    expect(deriveTelnetPort(8871)).toBe(28871);
    // pid 超过模数时对基数取模
    expect(deriveTelnetPort(93015)).toBe(23015);
  });

  it('端口永远不超过 65535（原来的 % 50000 会越界）', () => {
    // % 50000 时 20000 + 49999 = 69999 越界；% 45000 的最大值是 64999
    expect(deriveTelnetPort(49999)).toBe(24999);
    for (const pid of [1, 45535, 45536, 49999, 50000, 59999, 99999, 2147483647]) {
      const port = deriveTelnetPort(pid);
      expect(port).toBeGreaterThanOrEqual(20000);
      expect(port).toBeLessThanOrEqual(65535);
    }
  });
});

describe('toTargetProcess', () => {
  it('补上所属服务器与专属端口，其余字段原样带过来', () => {
    const proc = makeProbeProcess({});
    expect(toTargetProcess('server-1', '192.168.1.101', proc)).toEqual({
      serverId: 'server-1',
      serverName: '192.168.1.101',
      pid: 31012,
      user: 'app',
      command: 'java -jar /app/demo/demo-order.jar',
      startedAt: 'Sat Nov 28 09:12:10 2026',
      telnetPort: 51012,
    });
  });
});
