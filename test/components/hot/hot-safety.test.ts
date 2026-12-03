/**
 * @file 热更新页纯规则的安全回归：未知 JVM 版本、boot jar、失败结果与全跳过文案
 */
import { describe, expect, it } from 'vitest';
import {
  failedRun,
  preflightReasonOf,
  targetJavaMajorOf,
  type HotNode,
  type ServerProbe,
} from '../../../src/components/hot/hot-rules';
import { formatResultText, resultToneOf, serverStateOf } from '../../../src/components/hot/hot-format';
import { makeServer, makeTargetProcess } from '../../helpers';

const nodeOf = (serverId: string): HotNode => ({
  target: makeTargetProcess({ serverId }),
  selected: true,
  status: 'pending',
  classLoaderHash: null,
  message: '',
});

const probeOf = (serverId: string, javaVersion: string | null): ServerProbe => ({
  serverId,
  status: 'ok',
  error: null,
  env: {
    javaVersion,
    arthasVersions: ['3.7.3'],
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
  processes: [],
});

describe('目标 JVM 版本未知时的保守处理', () => {
  it('任一选中服务器取不到版本号时返回 null，不排除未知服务器', () => {
    const nodes = [nodeOf('s1'), nodeOf('s2')];
    const probes = [probeOf('s1', '1.8.0_332'), probeOf('s2', null)];
    expect(targetJavaMajorOf(nodes, probes)).toBeNull();
  });

  it('目标 JVM 版本未知时在 prepare 前拦住', () => {
    const reason = preflightReasonOf(
      [nodeOf('s1')],
      [probeOf('s1', null)],
      [makeServer({ id: 's1', name: 's1' })],
      null,
    );
    expect(reason).toContain('无法确定目标 JVM');
  });
});

describe('失败结果条', () => {
  it('整条链路异常时显示结论性文案与失败色调', () => {
    const result = failedRun('上传失败：连接中断', 2);
    expect(formatResultText(result, true)).toContain('本次热更新失败');
    expect(formatResultText(result, true)).toContain('上传失败');
    expect(resultToneOf(result)).toBe('fail');
  });
});

describe('服务器节点汇总', () => {
  it('全部节点被跳过时明确显示 N 个未执行', () => {
    const nodes: HotNode[] = [
      { ...nodeOf('s1'), status: 'skipped' },
      { ...nodeOf('s1'), status: 'skipped' },
    ];
    expect(serverStateOf(nodes)).toEqual({ tone: 'info', label: '2 个未执行' });
  });
});
