/**
 * @file 链路 prepare 的单测：编译 → 收集产物 → 主版本号拦截 → 上传 → 取差异
 *
 * 属主的前置拦截在 pipeline-guards.test.ts，精确编译在 pipeline-fast-compile.test.ts，
 * 一次热更多个类在 pipeline-multi-class.test.ts（单个文件不超过 300 行）。
 */
import { join } from 'node:path';
import { utimes, writeFile } from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
// import 顺序要紧：假 SSH 与假编译进程都要在被测模块之前装上
import { fakeSsh } from '../fake-ssh.js';
import { fakeBuild } from '../fake-build.js';
import { cancelRun, execute, prepare, setClasspathCacheDirProvider } from '../../../public/host/pipeline.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  collectEvents,
  makeProjectRoot,
  makeResponder,
  makeServer,
  makeTarget,
  type ResponderOptions,
} from './pipeline-helpers.js';

/** classpath 缓存目录：放临时目录里，不碰插件的真实数据目录 */
const CLASSPATH_CACHE_DIR = mkdtempSync(join(tmpdir(), 'hr-cp-cache-'));

// 精确编译要用缓存目录；换成临时目录，单测不往真实数据目录里写东西
setClasspathCacheDirProvider(() => CLASSPATH_CACHE_DIR);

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
    javaHome: '/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home',
    mvnArgs: ['-o', '-Dcheckstyle.skip=true', '-q'],
    // 这一组用例测的是「编译 → 收集 → 上传」的链路本身，编译方式固定用 mvn；
    // 精确编译（fast）另有一组用例
    compileMode: 'maven' as const,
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

describe('prepare', () => {
  it('编译 → 收集产物 → 上传，返回产物清单与远端目录', async () => {
    const root = await makeProjectRoot(52);
    const events = collectEvents();
    try {
      const result = await prepare(makeRequest(root));
      expect(result.buildId).toBe('build-1');
      expect(result.classFiles.map((file) => [file.className, file.name])).toEqual([['com.x.A', 'A.class']]);
      expect(result.majorVersion).toBe(52);
      expect(Object.keys(result.remoteDirs)).toEqual(['s1']);
      expect(result.remoteDirs.s1).toContain('/tmp/hotdeploy-a/A-');
      expect(result.failedServers).toEqual([]);
      expect(result.diffs).toEqual([]);
    } finally {
      events.stop();
    }
    // 编译用的是项目配置的 mvn 与 JAVA_HOME
    expect(fakeBuild.calls[0].command).toBe('/opt/maven/bin/mvn');
    expect(fakeBuild.calls[0].args).toEqual(['-o', '-Dcheckstyle.skip=true', '-q', 'compile']);
    expect(fakeBuild.calls[0].cwd).toBe(`${root}/demo-order`);
    expect(fakeBuild.calls[0].javaHome).toBe('/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home');
    // 编译开始与结束都推了日志
    expect(events.logs.map((item) => item.line.level)).toContain('ok');
    expect(events.logs[0].line.text).toContain('编译 demo-order');
  });

  it('先递归建工作目录，再独占创建批次目录并校验属主', async () => {
    const root = await makeProjectRoot(52);
    await prepare(makeRequest(root));
    // 工作目录是递归建出来的，并带上 -m 700：新建的目录只属主可写，
    // 不然会被自己的 dir-trust 校验（group 可写即拒）挡下来
    const workDirIndex = fakeSsh.commands.findIndex(
      (command) => command === "mkdir -p -m 700 '/tmp/hotdeploy-a'",
    );
    const batchDirIndex = fakeSsh.commands.findIndex((command) => command.startsWith("mkdir '/tmp/hotdeploy-a/A-"));
    expect(workDirIndex).toBeGreaterThanOrEqual(0);
    expect(batchDirIndex).toBeGreaterThan(workDirIndex);
    expect(fakeSsh.commands[batchDirIndex]).not.toContain('-p');
    expect(fakeSsh.commands.some((command) => command.startsWith("stat -c '%U'"))).toBe(true);
  });

  it('编译失败时报「编译失败」', async () => {
    const root = await makeProjectRoot(52);
    fakeBuild.options = { lines: ['[ERROR] 编译不过'], exitCode: 1, hold: false };
    await expect(prepare(makeRequest(root))).rejects.toThrow('编译失败');
  });

  it('class 主版本号高于目标 JVM 时在上传之前就拦住', async () => {
    const root = await makeProjectRoot(61);
    await expect(prepare(makeRequest(root))).rejects.toThrow('高于目标 JVM');
    // 没到上传这一步
    expect(fakeSsh.commands.some((command) => command.startsWith('mkdir '))).toBe(false);
  });

  it('目标 JVM 版本未知时跳过这道校验', async () => {
    const root = await makeProjectRoot(61);
    const result = await prepare(makeRequest(root, { targetJavaMajorVersion: null }));
    expect(result.majorVersion).toBe(61);
  });

  it('找不到编译产物时报「未找到编译产物」', async () => {
    const root = await makeProjectRoot(52);
    await expect(
      prepare(makeRequest(root, { classNames: ['com.x.NotThere'] })),
    ).rejects.toThrow('未找到编译产物');
  });

  it('上传失败的服务器记入 failedServers；全部失败时报「上传失败」', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, mkdirFailsOn: ['/tmp/hotdeploy-a'] });
    await expect(prepare(makeRequest(root))).rejects.toThrow('上传失败');
  });

  it('一台成功一台失败时不算全部失败，失败的记进 failedServers', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, mkdirFailsOn: ['/tmp/hotdeploy-b'] });
    const result = await prepare(
      makeRequest(root, {
        servers: [
          makeServer({ id: 's1', remoteWorkDir: '/tmp/hotdeploy-a' }),
          makeServer({ id: 's2', name: '第二台', remoteWorkDir: '/tmp/hotdeploy-b' }),
        ],
      }),
    );
    expect(Object.keys(result.remoteDirs)).toEqual(['s1']);
    expect(result.failedServers).toHaveLength(1);
    expect(result.failedServers[0].serverId).toBe('s2');
    expect(result.failedServers[0].error).toContain('创建失败');
  });

  it('取差异失败不阻断：该条差异记下原因，prepare 仍然成功', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, dumpFails: true });
    const result = await prepare(
      makeRequest(root, {
        servers: [makeServer({ id: 's1', env: 'prod' })],
        previewNodes: [makeTarget({ serverId: 's1' })],
      }),
    );
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0].ok).toBe(false);
    expect(result.diffs[0].error).toContain('dump');
    expect(result.diffs[0].oldSource).toBe('');
  });

  it('取差异成功时两端都是反编译源码，差异源带上是哪个类', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
    const result = await prepare(
      makeRequest(root, {
        servers: [makeServer({ id: 's1', env: 'prod' })],
        previewNodes: [makeTarget({ serverId: 's1' })],
      }),
    );
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0].className).toBe('com.x.A');
    expect(result.diffs[0].ok).toBe(true);
    // 当前运行版本来自 dump 落盘的字节码，本地新版本来自上传目录里的 class，两端都走 HrDecompile
    expect(result.diffs[0].oldSource).toContain('int current;');
    expect(result.diffs[0].newSource).toContain('int fresh;');
  });

  it('同一台服务器的多个节点只取一次差异', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
    const result = await prepare(
      makeRequest(root, {
        servers: [makeServer({ id: 's1', env: 'prod' })],
        previewNodes: [makeTarget({ serverId: 's1', pid: 1 }), makeTarget({ serverId: 's1', pid: 2 })],
      }),
    );
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0].pid).toBe(1);
  });

  it('需要取差异的服务器额外上传了 HrDecompile.class', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
    await prepare(
      makeRequest(root, {
        servers: [makeServer({ id: 's1', env: 'prod' })],
        previewNodes: [makeTarget({ serverId: 's1' })],
      }),
    );
    expect(fakeSsh.commands.some((command) => command.includes('HrDecompile.class'))).toBe(true);
  });

  it('上传期间点了中止：上传照常做完，但 prepare 以「已取消」收场，不取差异、不留批次登记', async () => {
    const root = await makeProjectRoot(52);
    const baseResponder = makeResponder(DEFAULT_OPTIONS);
    // 第一个文件开始写入（上传进行中）时点中止
    fakeSsh.respond = (command: string) => {
      const reply = baseResponder(command);
      if (command.startsWith('cat > ')) cancelRun('build-1');
      return reply;
    };
    await expect(
      prepare(
        makeRequest(root, {
          servers: [makeServer({ id: 's1', env: 'prod' })],
          previewNodes: [makeTarget({ serverId: 's1' })],
        }),
      ),
    ).rejects.toThrow('已取消');
    // 没有进入取差异（那会 attach 生产机上的目标 JVM），渲染层也就不会再弹确认框
    expect(fakeSsh.commands.some((command) => command.includes('sc -d'))).toBe(false);
    await expect(execute('build-1', [])).rejects.toThrow('未知的批次号');
  });

  it('上传根目录是别的用户抢先建的时候，这台服务器上传失败，一个字节都不写进去', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, workDirStat: 'attacker 777 directory\n' });
    await expect(prepare(makeRequest(root))).rejects.toThrow('上传失败');
    expect(fakeSsh.commands.some((command) => command.startsWith('cat > '))).toBe(false);
    // 根目录没有通过检查，批次目录也不建
    expect(fakeSsh.commands.some((command) => command.startsWith("mkdir '/tmp"))).toBe(false);
  });

  it('上传根目录是符号链接时同样拒绝', async () => {
    const root = await makeProjectRoot(52);
    fakeSsh.respond = makeResponder({
      ...DEFAULT_OPTIONS,
      workDirStat: "root 777 symbolic link to '/data/hot'\n",
    });
    await expect(prepare(makeRequest(root))).rejects.toThrow('不是真实目录');
    expect(fakeSsh.commands.some((command) => command.startsWith('cat > '))).toBe(false);
  });

  it('上次编译残留的内部 class 不当成产物上传，并打一条 warn 日志说明', async () => {
    const root = await makeProjectRoot(52);
    const stale = join(root, 'demo-order', 'target', 'classes', 'com', 'x', 'A$2.class');
    await writeFile(stale, Buffer.alloc(16));
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(stale, tenMinutesAgo, tenMinutesAgo);
    const events = collectEvents();
    try {
      const result = await prepare(makeRequest(root));
      expect(result.classFiles.map((file) => file.name)).toEqual(['A.class']);
      expect(events.logs.some((item) => item.line.level === 'warn' && item.line.text.includes('A$2.class'))).toBe(true);
    } finally {
      events.stop();
    }
    expect(fakeSsh.commands.some((command) => command.includes('A$2.class'))).toBe(false);
  });
});
