/**
 * @file 链路的前置拦截：prepare 的属主校验，以及 execute 的「有一个节点替换不了，整批都不执行」
 *
 * 属主校验的用例从 pipeline-prepare.test.ts 移来（那个文件超过了 300 行的上限）：
 * 生产差异预览会先 attach 目标 JVM，所以属主校验必须在上传与 attach 之前。
 */
// import 顺序要紧：假 SSH 与假编译进程都要在被测模块之前装上
import { fakeSsh } from '../fake-ssh.js';
import { fakeBuild } from '../fake-build.js';
import { execute, prepare } from '../../../public/host/pipeline.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeProjectRoot, makeResponder, makeServer, makeTarget, type ResponderOptions, type TargetStub } from './pipeline-helpers.js';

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
 * @param servers - 目标服务器
 * @param previewNodes - 需要取差异的节点
 * @returns 准备请求
 */
const makeRequest = (rootPath: string, servers: ReturnType<typeof makeServer>[], previewNodes: TargetStub[]) => ({
  buildId: 'build-1',
  targetJavaMajorVersion: 8,
  project: {
    id: 'p1',
    name: 'DemoProject',
    rootPath,
    mvnPath: '/opt/maven/bin/mvn',
    javaHome: '/jdk8',
    mvnArgs: ['-o', '-q'],
    compileMode: 'maven' as const,
    modules: [],
  },
  module: { id: 'm1', moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1'] },
  javaFiles: [`${rootPath}/demo-order/src/main/java/com/x/A.java`],
  classNames: ['com.x.A'],
  servers,
  previewNodes,
});

beforeEach(() => {
  fakeSsh.reset();
  fakeBuild.reset();
  fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
});

describe('prepare 的前置拦截', () => {
  it('配置了「开始时发送文本」切换身份时：目录属主按目标用户校验，不是 SSH 登录用户', async () => {
    const root = await makeProjectRoot(52);
    // SSH 用 root 登录，但命令切到 appuser 身份执行，目录也是 appuser 建的
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, dirOwner: 'appuser' });
    await prepare(
      makeRequest(root, [makeServer({ username: 'root', startText: 'su - appuser' })], []),
    );
    // 上传成功：属主要求是 appuser，假应答也说目录属主是 appuser
    expect(fakeSsh.commands.some((command) => command.includes('stat -c'))).toBe(true);
  });

  it('配置了「开始时发送文本」切换身份时：非 root 也能 attach 目标用户的 JVM', async () => {
    const root = await makeProjectRoot(52);
    // SSH 是 root，但切到 appuser 身份执行 —— appuser 是 JVM 的属主，可以 attach
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, dirOwner: 'appuser' });
    await prepare(
      makeRequest(root, [makeServer({ username: 'root', startText: 'su - appuser' })], [makeTarget({ user: 'appuser' })]),
    );
    expect(fakeSsh.commands.length).toBeGreaterThan(0);
  });

  it('切换身份后 attach 权限按目标用户判：目标 JVM 属主不是那个用户时拦下', async () => {
    const root = await makeProjectRoot(52);
    await expect(
      prepare(
        makeRequest(root, [makeServer({ username: 'root', startText: 'su - appuser' })], [makeTarget({ user: 'app' })]),
      ),
    ).rejects.toThrow('非 root 只能 attach 自己启动的 JVM');
    expect(fakeBuild.calls).toHaveLength(0);
  });

  it('生产预览节点的属主不匹配时，在上传与 attach 之前拦截', async () => {
    const root = await makeProjectRoot(52);
    await expect(
      prepare(
        makeRequest(
          root,
          [makeServer({ id: 's1', username: 'deploy', env: 'prod' })],
          [makeTarget({ serverId: 's1', user: 'app' })],
        ),
      ),
    ).rejects.toThrow('非 root 只能 attach 自己启动的 JVM');
    expect(fakeBuild.calls).toHaveLength(0);
    expect(fakeSsh.commands).toHaveLength(0);
  });
});

describe('execute 的前置拦截', () => {
  it('无权 attach 的节点排在后面时，前面的节点也不替换：目标 JVM 里不能一半新一半旧', async () => {
    const root = await makeProjectRoot(52);
    const baseResponder = makeResponder(DEFAULT_OPTIONS);
    // 登录用户是 deploy：上传目录的属主校验按 deploy 应答
    fakeSsh.respond = (command: string) =>
      command.startsWith('stat ')
        ? { stdout: 'deploy\n', stderr: '', code: 0 }
        : baseResponder(command);
    const server = makeServer({ username: 'deploy' });
    await prepare(makeRequest(root, [server], []));
    fakeSsh.commands = [];
    fakeSsh.respond = baseResponder;

    const result = await execute('build-1', [
      makeTarget({ pid: 93015, user: 'deploy' }),
      makeTarget({ pid: 93016, user: 'app' }),
    ]);

    expect(result.nodes.map((node) => node.status)).toEqual(['skipped', 'failed']);
    expect(result.nodes[1]?.message).toContain('非 root 只能 attach 自己启动的 JVM');
    expect(result.nodes[0]?.message).toContain('整批未替换');
    // 一个 retransform 都没发出去
    expect(fakeSsh.commands.some((command) => command.includes('retransform -c'))).toBe(false);
  });

  it('上传失败的服务器上的节点不算「无法执行」，不连累其它服务器', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, mkdirFailsOn: ['/tmp/hotdeploy-b'] });
    await prepare(
      makeRequest(
        root,
        [
          makeServer({ id: 's1', remoteWorkDir: '/tmp/hotdeploy-a' }),
          makeServer({ id: 's2', name: '第二台', remoteWorkDir: '/tmp/hotdeploy-b' }),
        ],
        [],
      ),
    );
    fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);

    const result = await execute('build-1', [
      makeTarget({ serverId: 's1', pid: 93015 }),
      makeTarget({ serverId: 's2', serverName: '第二台', pid: 93016 }),
    ]);

    expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'skipped']);
  });
});
