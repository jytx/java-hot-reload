/**
 * @file 链路 execute 的单测：串行、失败即停、中止、上传失败的服务器被排除、连接复用、事件顺序
 */
// import 顺序要紧：假 SSH 与假编译进程都要在被测模块之前装上
import { fakeSsh } from '../fake-ssh.js';
import { fakeBuild } from '../fake-build.js';
import { cancelRun, execute, prepare } from '../../../public/host/pipeline.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  collectEvents,
  makeProjectRoot,
  makeResponder,
  makeServer,
  makeTarget,
  sample,
  type ResponderOptions,
} from './pipeline-helpers.js';

/** 默认的远端应答开关 */
const DEFAULT_OPTIONS: ResponderOptions = {
  mkdirFailsOn: [],
  classNotLoaded: false,
  retransformFails: false,
  dumpFails: false,
};

/**
 * 造一个准备请求
 * @param rootPath - 工程根目录
 * @param overrides - 覆盖字段
 * @returns 准备请求
 */
const makeRequest = (rootPath: string, overrides: Record<string, unknown> = {}) => ({
  buildId: 'build-1',
  targetJavaMajorVersion: 8,
  project: {
    id: 'p1',
    name: 'DemoProject',
    rootPath,
    mvnPath: '/opt/maven/bin/mvn',
    javaHome: '/jdk8',
    mvnArgs: ['-o', '-q'],
    modules: [],
  },
  module: { id: 'm1', moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1'] },
  javaFiles: [`${rootPath}/demo-order/src/main/java/com/x/A.java`],
  classNames: ['com.x.A'],
  servers: [makeServer({})],
  previewNodes: [],
  ...overrides,
});

beforeEach(() => {
  fakeSsh.reset();
  fakeBuild.reset();
  fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
});

describe('execute', () => {
  it('节点串行执行：每个节点开始与结束各推一次 hr:node', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    const events = collectEvents();
    try {
      const result = await execute('build-1', [
        makeTarget({ pid: 93015 }),
        makeTarget({ pid: 93016 }),
      ]);
      expect(result.cancelled).toBe(false);
      expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'ok']);
      expect(result.nodes[0].classLoaderHash).toBe('70dea4e');
      // 成功时 NodeResult.message 也按契约保留 Arthas 输出的最后一行。
      expect(result.nodes[0].message).toBe('demo.MathGame');
      expect(events.nodes.map((item) => item.node.status)).toEqual(['running', 'ok', 'running', 'ok']);
      // 事件里的批次号与请求一致
      expect(events.nodes.every((item) => item.buildId === 'build-1')).toBe(true);
    } finally {
      events.stop();
    }
  });

  it('某个节点失败即停：后面的节点置为 skipped', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, retransformFails: true });
    const result = await execute('build-1', [
      makeTarget({ pid: 93015 }),
      makeTarget({ pid: 93016 }),
      makeTarget({ pid: 93017 }),
    ]);
    expect(result.nodes.map((node) => node.status)).toEqual(['failed', 'skipped', 'skipped']);
    expect(result.nodes[0].message).toContain('attempted to add a method');
    // hash 已经成功取到，即使替换失败也要留在节点结果里供台账使用。
    expect(result.nodes[0].classLoaderHash).toBe('70dea4e');
  });

  it('失败即停时也推了 hr:node 事件（running → failed → skipped）', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, retransformFails: true });
    const events = collectEvents();
    try {
      await execute('build-1', [makeTarget({ pid: 93015 }), makeTarget({ pid: 93016 })]);
      expect(events.nodes.map((item) => item.node.status)).toEqual(['running', 'failed', 'skipped']);
    } finally {
      events.stop();
    }
  });

  it('上传失败的服务器上的节点被排除（skipped）', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, mkdirFailsOn: ['/tmp/hotdeploy-b'] });
    await prepare(
      makeRequest(root, {
        servers: [
          makeServer({ id: 's1', remoteWorkDir: '/tmp/hotdeploy-a' }),
          makeServer({ id: 's2', name: '第二台', remoteWorkDir: '/tmp/hotdeploy-b' }),
        ],
      }),
    );
    fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
    const result = await execute('build-1', [
      makeTarget({ serverId: 's1', pid: 93015 }),
      makeTarget({ serverId: 's2', serverName: '第二台', pid: 93016 }),
    ]);
    expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'skipped']);
    expect(result.nodes[1].message).toContain('上传失败');
  });

  it('中止：当前节点做完即停，后面的节点置为 skipped', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    const events = collectEvents();
    try {
      // 第一个节点结束时立刻中止
      const listener = (): void => {
        cancelRun('build-1');
      };
      document.addEventListener('hr:node', listener, { once: true });
      const result = await execute('build-1', [
        makeTarget({ pid: 93015 }),
        makeTarget({ pid: 93016 }),
        makeTarget({ pid: 93017 }),
      ]);
      expect(result.cancelled).toBe(true);
      expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'skipped', 'skipped']);
    } finally {
      events.stop();
    }
  });

  it('同一服务器连续的节点复用同一条 SSH 连接，换服务器才另开一条', async () => {
    const root = await makeProjectRoot(52);
    await prepare(
      makeRequest(root, {
        servers: [
          makeServer({ id: 's1', remoteWorkDir: '/tmp/hotdeploy-a' }),
          makeServer({ id: 's2', name: '第二台', remoteWorkDir: '/tmp/hotdeploy-b' }),
        ],
      }),
    );
    const before = fakeSsh.connects;
    await execute('build-1', [
      makeTarget({ serverId: 's1', pid: 93015 }),
      makeTarget({ serverId: 's1', pid: 93016 }),
      makeTarget({ serverId: 's2', serverName: '第二台', pid: 93017 }),
    ]);
    // 两台服务器各一条连接
    expect(fakeSsh.connects - before).toBe(2);
  });

  it('类未被加载时节点失败，消息写明原因', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, classNotLoaded: true });
    const result = await execute('build-1', [makeTarget({ pid: 93015 })]);
    expect(result.nodes[0].status).toBe('failed');
    expect(result.nodes[0].message).toContain('未被加载');
  });

  it('retransform 的 size 与上传的 class 文件数不符时判为失败', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    // 样本里的 size 是 1，而本次上传了 1 个 class —— 改成 size: 5 来制造不符
    fakeSsh.respond = (command: string) => {
      if (command.includes('retransform -c')) {
        return {
          stdout: [
            '[arthas@93015]$ retransform -c 70dea4e /tmp/x/A.class | plaintext',
            'retransform success, size: 5, classes:',
            'com.x.A',
            '[arthas@93015]$ ',
          ].join('\n'),
          stderr: '',
          code: 0,
        };
      }
      return makeResponder(DEFAULT_OPTIONS)(command);
    };
    const result = await execute('build-1', [makeTarget({ pid: 93015 })]);
    expect(result.nodes[0].status).toBe('failed');
    expect(result.nodes[0].message).toContain('size: 5');
    expect(result.nodes[0].classLoaderHash).toBe('70dea4e');
  });

  it('多个不同 classLoaderHash 时取第一个，并推 warn 日志', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    const baseResponder = makeResponder(DEFAULT_OPTIONS);
    fakeSsh.respond = (command: string) => {
      if (!command.includes('sc -d')) return baseResponder(command);
      const raw = sample('01-sc-d-raw.txt').replace(
        'classLoaderHash   70dea4e',
        'classLoaderHash   70dea4e\n classLoaderHash   1b6d3586',
      );
      return { stdout: raw, stderr: '', code: 0 };
    };
    const events = collectEvents();
    try {
      const result = await execute('build-1', [makeTarget({ pid: 93015 })]);
      expect(result.nodes[0].classLoaderHash).toBe('70dea4e');
      expect(events.logs.some((item) => item.line.level === 'warn' && item.line.text.includes('取第一个'))).toBe(
        true,
      );
    } finally {
      events.stop();
    }
  });

  it('执行期间的 Arthas 输出也进日志', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    const events = collectEvents();
    try {
      await execute('build-1', [makeTarget({ pid: 93015 })]);
      const texts = events.logs.map((item) => item.line.text);
      expect(texts.some((text) => text.includes('classLoaderHash 70dea4e'))).toBe(true);
      expect(texts.some((text) => text.includes('retransform success'))).toBe(true);
      // 完整输出也进日志（界面结果条上的「完整输出见下方日志」靠它）
      expect(texts.some((text) => text.includes('code-source'))).toBe(true);
    } finally {
      events.stop();
    }
  });

  it('非 root 登录用户不能 attach 其他用户的 JVM，连接前即失败', async () => {
    const root = await makeProjectRoot(52);
    const baseResponder = makeResponder(DEFAULT_OPTIONS);
    fakeSsh.respond = (command: string) =>
      command.startsWith('stat ')
        ? { stdout: 'deploy\n', stderr: '', code: 0 }
        : baseResponder(command);
    await prepare(makeRequest(root, { servers: [makeServer({ username: 'deploy' })] }));
    fakeSsh.commands = [];
    const result = await execute('build-1', [makeTarget({ user: 'app' })]);
    expect(result.nodes[0].status).toBe('failed');
    expect(result.nodes[0].message).toContain('非 root 只能 attach 自己启动的 JVM');
    expect(fakeSsh.commands).toHaveLength(0);
  });

  it('同一批次并发 execute 时直接拒绝，避免节点并行执行', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    const first = execute('build-1', [makeTarget({ pid: 93015 })]);
    await expect(execute('build-1', [makeTarget({ pid: 93016 })])).rejects.toThrow('正在执行');
    await expect(first).resolves.toMatchObject({ cancelled: false });
  });

  it('未知的批次号直接报错', async () => {
    await expect(execute('不存在的批次', [])).rejects.toThrow('未知的批次号');
  });

  it('execute 之后清除批次登记：同一批次号不能再次 execute', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    await execute('build-1', [makeTarget({ pid: 93015 })]);
    await expect(execute('build-1', [makeTarget({ pid: 93015 })])).rejects.toThrow('未知的批次号');
  });

  it('prepare 失败后不留登记', async () => {
    const root = await makeProjectRoot(52);
    fakeBuild.options = { lines: ['[ERROR] 编译不过'], exitCode: 1, hold: false };
    await expect(prepare(makeRequest(root))).rejects.toThrow('编译失败');
    await expect(execute('build-1', [])).rejects.toThrow('未知的批次号');
  });
});
