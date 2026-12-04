/**
 * @file server-view.ts 的单测：认证方式、环境徽标、连接地址、部署模块清单、配置指纹、绑定清理、地址查重、探测时间
 */
import { describe, expect, it } from 'vitest';
import {
  authLabelOf,
  bindingsOfServer,
  deployedModuleLabelsOf,
  deployedModuleTextOf,
  duplicateEndpointOf,
  endpointOf,
  envBadgeOf,
  fingerprintOf,
  formatClock,
  probeAffectingChanged,
  withoutServerBinding,
} from '../../../src/components/servers/server-view';
import { makeModule, makeProject, makeServer } from '../../helpers';

describe('认证方式与环境徽标', () => {
  it('认证方式显示中文名', () => {
    expect(authLabelOf('password')).toBe('密码');
    expect(authLabelOf('privateKey')).toBe('私钥');
  });

  it('环境是自由填写的文本，原样显示；没填就不显示徽标', () => {
    expect(envBadgeOf('生产')).toEqual({ text: '生产', tone: 'info' });
    expect(envBadgeOf('灰度环境')).toEqual({ text: '灰度环境', tone: 'info' });
    expect(envBadgeOf('')).toBeNull();
    expect(envBadgeOf('  ')).toBeNull();
  });
});

describe('连接地址', () => {
  it('拼成 user@host:port', () => {
    const server = makeServer({ username: 'root', host: '192.168.1.101', port: 22 });
    expect(endpointOf(server)).toBe('root@192.168.1.101:22');
  });

  it('端口与用户名按配置取，不写死', () => {
    const server = makeServer({ username: 'app', host: '10.0.0.8', port: 2222 });
    expect(endpointOf(server)).toBe('app@10.0.0.8:2222');
  });
});

describe('部署模块清单', () => {
  const demo = makeProject({
    id: 'p1',
    name: 'DemoProject',
    modules: [
      makeModule({ moduleDir: 'demo-order', serverIds: ['s1', 's2'] }),
      makeModule({ moduleDir: 'demo-base', serverIds: ['s1'] }),
    ],
  });
  const wms = makeProject({
    id: 'p2',
    name: 'DemoWms',
    modules: [makeModule({ moduleDir: 'demo-wms-server', serverIds: ['s2'] })],
  });

  it('跨项目汇总这台服务器上的模块，带项目名', () => {
    expect(deployedModuleLabelsOf([demo, wms], 's1')).toEqual(['DemoProject：demo-order', 'DemoProject：demo-base']);
    expect(deployedModuleLabelsOf([demo, wms], 's2')).toEqual(['DemoProject：demo-order', 'DemoWms：demo-wms-server']);
  });

  it('没有绑定任何模块时是空数组', () => {
    expect(deployedModuleLabelsOf([demo, wms], 's9')).toEqual([]);
    expect(deployedModuleLabelsOf([], 's1')).toEqual([]);
  });

  it('展示文案：顿号分隔；没有绑定时给一句说明', () => {
    expect(deployedModuleTextOf(['DemoProject：demo-order', 'DemoProject：demo-base'])).toBe('DemoProject：demo-order、DemoProject：demo-base');
    expect(deployedModuleTextOf([])).toBe('未绑定任何模块');
  });
});

describe('模块绑定与服务器的关系', () => {
  const demo = makeProject({
    id: 'p1',
    name: 'DemoProject',
    modules: [
      makeModule({ moduleDir: 'demo-order', serverIds: ['s1', 's2'] }),
      makeModule({ moduleDir: 'demo-base', serverIds: ['s1'] }),
    ],
  });

  it('bindingsOfServer：列出绑定了这台服务器的模块', () => {
    expect(bindingsOfServer([demo], 's1')).toEqual([
      { projectName: 'DemoProject', moduleDir: 'demo-order' },
      { projectName: 'DemoProject', moduleDir: 'demo-base' },
    ]);
    expect(bindingsOfServer([demo], 's9')).toEqual([]);
  });

  it('withoutServerBinding：去掉引用，不改入参', () => {
    const next = withoutServerBinding([demo], 's1');
    expect(next[0].modules.map((module) => module.serverIds)).toEqual([['s2'], []]);
    // 入参没被动过
    expect(demo.modules.map((module) => module.serverIds)).toEqual([['s1', 's2'], ['s1']]);
  });
});

describe('同一地址查重', () => {
  const existing = makeServer({ id: 's1', host: '192.168.1.101', port: 22 });

  it('host 与 port 都相同就是同一台机器', () => {
    const candidate = makeServer({ id: 's2', host: '192.168.1.101', port: 22 });
    expect(duplicateEndpointOf([existing], candidate)?.id).toBe('s1');
  });

  it('端口不同或主机不同不算重复', () => {
    expect(duplicateEndpointOf([existing], makeServer({ id: 's2', host: '192.168.1.101', port: 2222 }))).toBeNull();
    expect(duplicateEndpointOf([existing], makeServer({ id: 's2', host: '192.168.1.102', port: 22 }))).toBeNull();
  });

  it('同一台机器换一个登录用户不算重复：Arthas 库在各自的家目录下，能 attach 的进程也不同', () => {
    const app = makeServer({ id: 's2', host: '192.168.1.101', port: 22, username: 'app' });
    expect(duplicateEndpointOf([existing], app)).toBeNull();
    // 反过来：已有一条 app 用户的，再存一条 root 用户的也不算重复
    expect(duplicateEndpointOf([app], existing)).toBeNull();
  });

  it('登录用户只差首尾空白仍算同一个目标', () => {
    const padded = makeServer({ id: 's2', host: ' 192.168.1.101 ', port: 22, username: ' root ' });
    expect(duplicateEndpointOf([existing], padded)?.id).toBe('s1');
  });

  it('编辑自己不算重复', () => {
    expect(duplicateEndpointOf([existing], { ...existing })).toBeNull();
  });
});

describe('探测时间', () => {
  it('只显示时分，小时与分钟都补足两位', () => {
    const at = new Date(2026, 11, 2, 10, 20).getTime();
    expect(formatClock(at)).toBe('10:20');
    expect(formatClock(new Date(2026, 11, 2, 9, 5).getTime())).toBe('09:05');
  });
});

describe('配置指纹', () => {
  const base = makeServer({ id: 's1', host: '192.168.1.101', port: 22 });

  it('同一份配置的指纹相同', () => {
    expect(fingerprintOf(base)).toBe(fingerprintOf({ ...base }));
  });

  it('改了主机、端口、用户名、远端路径等字段算影响', () => {
    expect(probeAffectingChanged(base, { ...base, host: '192.168.1.102' })).toBe(true);
    expect(probeAffectingChanged(base, { ...base, port: 2222 })).toBe(true);
    expect(probeAffectingChanged(base, { ...base, username: 'app' })).toBe(true);
    expect(probeAffectingChanged(base, { ...base, javaPath: '/usr/bin/java' })).toBe(true);
    expect(probeAffectingChanged(base, { ...base, bootJarPath: '/opt/arthas-boot.jar' })).toBe(true);
    expect(probeAffectingChanged(base, { ...base, arthasVersion: '3.7.3' })).toBe(true);
  });

  it('只改名字、上传目录、密码这类不影响探测的字段不算影响', () => {
    expect(probeAffectingChanged(base, { ...base, name: '改了名' })).toBe(false);
    expect(probeAffectingChanged(base, { ...base, remoteWorkDir: '/data/hot' })).toBe(false);
    expect(probeAffectingChanged(base, { ...base, password: '另一个密码' })).toBe(false);
    expect(probeAffectingChanged(base, { ...base, env: 'prod' })).toBe(false);
  });
});
