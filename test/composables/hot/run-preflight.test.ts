/**
 * @file 热更新执行前检查的单测（纯函数）：目标 JVM 版本、拦截原因、涉及的服务器、要取差异的节点
 *
 * 规则本身在 src/composables/hot/run-preflight.ts；未知 JVM 版本等安全回归在 test/components/hot/hot-safety.test.ts。
 */
import { describe, expect, it } from 'vitest';
import {
  diffPreviewNodesOf,
  preflightReasonOf,
  previewNodesOf,
  targetJavaMajorOf,
  uniqueServersOf,
} from '../../../src/composables/hot/run-preflight';
import {
  makeHotNode as makeNode,
  makeProject,
  makeServer,
  makeServerProbe as makeProbe,
  makeTargetProcess,
} from '../../helpers';
import type { ServerConfig } from '../../../src/types/config';

/** 造一台以 root 登录的服务器：compareBeforeApply 决定它要不要先取差异 */
const makeServerWith = (id: string, compareBeforeApply: boolean): ServerConfig =>
  makeServer({ id, name: id, env: '测试', compareBeforeApply, username: 'root' });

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
    const reason = preflightReasonOf([node], probes, [makeServerWith('s1', false)], null);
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
      [makeServerWith('s1', false)],
      null,
    );
    expect(reason).toBeNull();
  });

  it('项目用的 JDK 比目标 JVM 新时拦住（class 主版本号会高于目标 JVM）', () => {
    const node = makeNode({ target: makeTargetProcess({ serverId: 's1' }) });
    const project = makeProject({
      javaHome: '/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home',
      modules: [],
    });
    const reason = preflightReasonOf(
      [node],
      [makeProbe({ serverId: 's1' })],
      [makeServerWith('s1', false)],
      project,
    );
    expect(reason).toContain('Java 17');
    expect(reason).toContain('目标节点是 Java 8');
  });

  it('JDK 与目标 JVM 同版本时不拦', () => {
    const node = makeNode({ target: makeTargetProcess({ serverId: 's1' }) });
    const project = makeProject({ modules: [] });
    expect(
      preflightReasonOf([node], [makeProbe({ serverId: 's1' })], [makeServerWith('s1', false)], project),
    ).toBeNull();
  });
});

describe('uniqueServersOf / previewNodesOf', () => {
  const servers = [makeServerWith('s1', false), makeServerWith('s2', true), makeServerWith('s3', true)];

  it('按勾选的节点去重取服务器', () => {
    const nodes = [
      makeNode({ target: makeTargetProcess({ serverId: 's1' }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's1', pid: 31055 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2' }) }),
    ];
    expect(uniqueServersOf(nodes, servers).map((server) => server.id)).toEqual(['s1', 's2']);
  });

  it('取差异的节点：每台开了提交前对比的服务器只取第一个选中节点', () => {
    const nodes = [
      makeNode({ target: makeTargetProcess({ serverId: 's1', pid: 1 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2', pid: 2 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2', pid: 3 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's3', pid: 4 }) }),
    ];
    const preview = previewNodesOf(nodes, servers);
    expect(preview.map((node) => node.pid)).toEqual([2, 4]);
  });

  it('没有服务器开启提交前对比时不取差异', () => {
    const nodes = [makeNode({ target: makeTargetProcess({ serverId: 's1' }) })];
    expect(previewNodesOf(nodes, servers)).toEqual([]);
  });
});

describe('diffPreviewNodesOf（「代码差异」取差异的节点）', () => {
  it('每台服务器都取第一个选中节点，测试环境也算（预览动作不限于生产）', () => {
    const nodes = [
      makeNode({ target: makeTargetProcess({ serverId: 's1', pid: 1 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's1', pid: 2 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's2', pid: 3 }) }),
      makeNode({ target: makeTargetProcess({ serverId: 's3', pid: 4 }) }),
    ];
    expect(diffPreviewNodesOf(nodes).map((node) => node.pid)).toEqual([1, 3, 4]);
  });

  it('一个节点都没勾时没有可取的节点', () => {
    expect(diffPreviewNodesOf([])).toEqual([]);
  });
});
