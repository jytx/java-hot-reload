/**
 * @file 链路 execute 的前置拦截：有一个节点就替换不了时，整批都不执行
 *
 * 从 pipeline-execute.test.ts 拆出来（那个文件已到 300 行的上限）。
 */
// import 顺序要紧：假 SSH 与假编译进程都要在被测模块之前装上
import { fakeSsh } from '../fake-ssh.js';
import { fakeBuild } from '../fake-build.js';
import { execute, prepare } from '../../../public/host/pipeline.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeProjectRoot, makeResponder, makeServer, makeTarget, type ResponderOptions } from './pipeline-helpers.js';

/** 默认的远端应答开关 */
const DEFAULT_OPTIONS: ResponderOptions = {
  mkdirFailsOn: [],
  classNotLoaded: false,
  retransformFails: false,
  jadFails: false,
};

/**
 * 造一个准备请求
 * @param rootPath - 工程根目录
 * @param servers - 目标服务器
 * @returns 准备请求
 */
const makeRequest = (rootPath: string, servers: ReturnType<typeof makeServer>[]) => ({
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
  javaFile: `${rootPath}/demo-order/src/main/java/com/x/A.java`,
  className: 'com.x.A',
  servers,
  previewNodes: [],
});

beforeEach(() => {
  fakeSsh.reset();
  fakeBuild.reset();
  fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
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
    await prepare(makeRequest(root, [server]));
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
      makeRequest(root, [
        makeServer({ id: 's1', remoteWorkDir: '/tmp/hotdeploy-a' }),
        makeServer({ id: 's2', name: '第二台', remoteWorkDir: '/tmp/hotdeploy-b' }),
      ]),
    );
    fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);

    const result = await execute('build-1', [
      makeTarget({ serverId: 's1', pid: 93015 }),
      makeTarget({ serverId: 's2', serverName: '第二台', pid: 93016 }),
    ]);

    expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'skipped']);
  });
});
