/**
 * @file 热更新页纯规则的测试：拦截条件、目标节点选取、结果汇总与文案格式化
 */
import { describe, expect, it } from 'vitest';
import {
  previewNodesOf,
  preflightReasonOf,
  summarizeRun,
  targetJavaMajorOf,
  uniqueServersOf,
  type HotNode,
  type ServerProbe,
} from '../../src/components/hot/hot-rules';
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
import { makeNodeResult, makeServer, makeTargetProcess } from '../helpers';
import type { ServerConfig } from '../../src/types/config';

/** 造一个节点 */
const makeNode = (overrides: Partial<HotNode>): HotNode => ({
  target: makeTargetProcess({}),
  selected: true,
  status: 'pending',
  classLoaderHash: null,
  message: '',
  ...overrides,
});

/** 造一个探测结果 */
const makeProbe = (overrides: Partial<ServerProbe>): ServerProbe => ({
  serverId: 's1',
  status: 'ok',
  error: null,
  env: {
    javaVersion: '1.8.0_332',
    arthasVersions: ['3.7.3'],
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
  processes: [],
  ...overrides,
});

/** 造一台服务器 */
const makeServerWith = (id: string, env: 'test' | 'prod'): ServerConfig =>
  makeServer({ id, name: id, env, username: 'root' });

describe('targetJavaMajorOf', () => {
  it('取所选节点所在服务器的最小主版本号（class 要兼容所有目标 JVM）', () => {
    const nodes = [
      makeNode({ target: makeTargetProcess({ serverId: 's1' }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2' }) }),
    ];
    const probes = [
      makeProbe({ serverId: 's1' }),
      makeProbe({ serverId: 's2', env: { ...makeProbe({}).env!, javaVersion: '11.0.2' } }),
    ];
    expect(targetJavaMajorOf(nodes, probes)).toBe(8);
  });

  it('探测不到版本时为 null', () => {
    const nodes = [makeNode({ target: makeTargetProcess({ serverId: 's1' }) })];
    const probes = [makeProbe({ serverId: 's1', env: null })];
    expect(targetJavaMajorOf(nodes, probes)).toBeNull();
  });
});

describe('preflightReasonOf', () => {
  it('一个节点都没勾时给出原因', () => {
    expect(preflightReasonOf([], [], [], null)).toBe('没有勾选任何节点');
  });

  it('服务器上没有安装 Arthas 时拦住，并指去 Arthas 页', () => {
    const node = makeNode({ target: makeTargetProcess({ serverId: 's1' }) });
    const probes = [
      makeProbe({ serverId: 's1', env: { ...makeProbe({}).env!, arthasVersions: [] } }),
    ];
    const reason = preflightReasonOf([node], probes, [makeServerWith('s1', 'test')], null);
    expect(reason).toContain('没有安装 Arthas');
    expect(reason).toContain('Arthas');
  });

  it('登录用户既不是 root 也不是进程属主时拦住', () => {
    const node = makeNode({
      target: makeTargetProcess({ serverId: 's1', user: 'app' }),
    });
    const server = makeServer({ id: 's1', name: 's1', username: 'dev' });
    const reason = preflightReasonOf([node], [makeProbe({ serverId: 's1' })], [server], null);
    expect(reason).toContain('无法 attach');
  });

  it('root 能 attach 任意用户的进程，不拦', () => {
    const node = makeNode({ target: makeTargetProcess({ serverId: 's1', user: 'app' }) });
    const reason = preflightReasonOf(
      [node],
      [makeProbe({ serverId: 's1' })],
      [makeServerWith('s1', 'test')],
      null,
    );
    expect(reason).toBeNull();
  });

  it('项目用的 JDK 比目标 JVM 新时拦住（class 主版本号会高于目标 JVM）', () => {
    const node = makeNode({ target: makeTargetProcess({ serverId: 's1' }) });
    const project = {
      id: 'p1',
      name: 'DemoProject',
      rootPath: '/root',
      mvnPath: 'mvn',
      javaHome: '/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home',
      mvnArgs: [],
      compileMode: 'fast' as const,
      modules: [],
    };
    const reason = preflightReasonOf(
      [node],
      [makeProbe({ serverId: 's1' })],
      [makeServerWith('s1', 'test')],
      project,
    );
    expect(reason).toContain('Java 17');
    expect(reason).toContain('目标节点是 Java 8');
  });

  it('JDK 与目标 JVM 同版本时不拦', () => {
    const node = makeNode({ target: makeTargetProcess({ serverId: 's1' }) });
    const project = {
      id: 'p1',
      name: 'DemoProject',
      rootPath: '/root',
      mvnPath: 'mvn',
      javaHome: '/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home',
      mvnArgs: [],
      compileMode: 'fast' as const,
      modules: [],
    };
    expect(
      preflightReasonOf([node], [makeProbe({ serverId: 's1' })], [makeServerWith('s1', 'test')], project),
    ).toBeNull();
  });
});

describe('uniqueServersOf / previewNodesOf', () => {
  const servers = [makeServerWith('s1', 'test'), makeServerWith('s2', 'prod'), makeServerWith('s3', 'prod')];

  it('按勾选的节点去重取服务器', () => {
    const nodes = [
      makeNode({ target: makeTargetProcess({ serverId: 's1' }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's1', pid: 31055 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2' }) }),
    ];
    expect(uniqueServersOf(nodes, servers).map((server) => server.id)).toEqual(['s1', 's2']);
  });

  it('取差异的节点：每台生产服务器只取第一个选中节点', () => {
    const nodes = [
      makeNode({ target: makeTargetProcess({ serverId: 's1', pid: 1 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2', pid: 2 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2', pid: 3 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's3', pid: 4 }) }),
    ];
    const preview = previewNodesOf(nodes, servers);
    expect(preview.map((node) => node.pid)).toEqual([2, 4]);
  });

  it('没有生产服务器时不取差异', () => {
    const nodes = [makeNode({ target: makeTargetProcess({ serverId: 's1' }) })];
    expect(previewNodesOf(nodes, servers)).toEqual([]);
  });
});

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
