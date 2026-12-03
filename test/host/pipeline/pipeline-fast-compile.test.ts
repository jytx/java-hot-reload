/**
 * @file 链路 prepare 的精确编译（compileMode=fast）单测：javac 只编译选中的文件，编不了时回退 mvn
 *
 * 从 pipeline-prepare.test.ts 拆出（那个文件超过了 300 行的上限）。
 */
// import 顺序要紧：假 SSH 与假编译进程都要在被测模块之前装上
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fakeSsh } from '../fake-ssh.js';
import { fakeBuild } from '../fake-build.js';
import { prepare, setClasspathCacheDirProvider } from '../../../public/host/pipeline.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { collectEvents, makeProjectRoot, makeResponder, makeServer, type ResponderOptions } from './pipeline-helpers.js';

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
 * 造一个用精确编译的项目配置
 * @param rootPath - 工程根目录
 * @returns 项目配置
 */
const fastProject = (rootPath: string) => ({
  id: 'p1',
  name: 'DemoProject',
  rootPath,
  mvnPath: '/opt/maven/bin/mvn',
  javaHome: '/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home',
  mvnArgs: ['-o', '-Dcheckstyle.skip=true', '-q'],
  compileMode: 'fast' as const,
  modules: [],
});

/**
 * 造一个准备请求
 * @param rootPath - 工程根目录
 * @param classNames - 要热更的类全名
 * @returns 准备请求
 */
const makeRequest = (rootPath: string, classNames: string[]) => ({
  buildId: 'build-1',
  targetJavaMajorVersion: 8,
  project: fastProject(rootPath),
  module: { id: 'm1', moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1'] },
  javaFiles: classNames.map((className) => `${rootPath}/demo-order/src/main/java/${className.split('.').join('/')}.java`),
  classNames,
  servers: [makeServer({})],
  previewNodes: [],
});

beforeEach(() => {
  fakeSsh.reset();
  fakeBuild.reset();
  fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
});

describe('prepare 的精确编译（compileMode=fast）', () => {
  it('javac 编译成功时不跑 mvn compile，产物取 javac 的输出目录', async () => {
    const root = await makeProjectRoot(52);
    fakeBuild.options = {
      lines: [],
      exitCode: 0,
      hold: false,
      classpathOutput: '/tmp/dep-a.jar:/tmp/dep-b.jar',
      // javac 编出来的 class 主版本号故意与 target/classes 里的不同，
      // 用来证明收集的确实是 javac 的产物而不是 mvn 留下的
      javacClasses: [{ className: 'com.x.A', majorVersion: 50 }],
    };

    const result = await prepare(makeRequest(root, ['com.x.A']));

    // 没有 mvn compile：只有依赖 classpath 那一条 mvn 命令
    expect(fakeBuild.calls.some((call) => call.args.includes('compile'))).toBe(false);
    // 跑过 javac，且只编译了选中的那一个 .java
    const javac = fakeBuild.calls.find((call) => call.command.endsWith('javac'));
    expect(javac).toBeDefined();
    expect(javac?.args).toContain(`${root}/demo-order/src/main/java/com/x/A.java`);
    // 产物取的是 javac 的输出目录（主版本号 50，不是 target/classes 里的 52）
    expect(result.majorVersion).toBe(50);
    expect(result.classFiles.map((file) => file.name)).toEqual(['A.class']);
  });

  it('javac 编译不了时回退到 mvn 编译整个模块，并在日志里说明', async () => {
    const root = await makeProjectRoot(52);
    fakeBuild.options = {
      lines: ['error: cannot find symbol'],
      exitCode: 0,
      hold: false,
      classpathOutput: '/tmp/dep-a.jar',
      javacExitCode: 1,
    };
    const events = collectEvents();
    try {
      const result = await prepare(makeRequest(root, ['com.x.A']));
      // 回退后照常走完：产物取 mvn 的 target/classes
      expect(result.majorVersion).toBe(52);
    } finally {
      events.stop();
    }
    // mvn compile 跑过了
    expect(fakeBuild.calls.some((call) => call.args.includes('compile'))).toBe(true);
    // 日志里说明了回退，用户能看出为什么慢了
    expect(events.logs.map((item) => item.line.text).join('\n')).toContain('改用 mvn 编译整个模块');
  });

  it('一次热更多个文件：javac 一条命令编译全部选中的文件，产物全部收集', async () => {
    const root = await makeProjectRoot(52);
    fakeBuild.options = {
      lines: [],
      exitCode: 0,
      hold: false,
      classpathOutput: '/tmp/dep-a.jar',
      javacClasses: [
        { className: 'com.x.A', majorVersion: 52 },
        { className: 'com.y.order.SaleOrderService', majorVersion: 52 },
      ],
    };

    const result = await prepare(makeRequest(root, ['com.x.A', 'com.y.order.SaleOrderService']));

    // 只跑了一次 javac（多个文件一起编，相互引用的类才能一起编出来），没有 mvn compile
    const javacCalls = fakeBuild.calls.filter((call) => call.command.endsWith('javac'));
    expect(javacCalls).toHaveLength(1);
    expect(javacCalls[0]?.args).toContain(`${root}/demo-order/src/main/java/com/x/A.java`);
    expect(javacCalls[0]?.args).toContain(`${root}/demo-order/src/main/java/com/y/order/SaleOrderService.java`);
    expect(fakeBuild.calls.some((call) => call.args.includes('compile'))).toBe(false);
    expect(result.classFiles.map((file) => [file.className, file.name])).toEqual([
      ['com.x.A', 'A.class'],
      ['com.y.order.SaleOrderService', 'SaleOrderService.class'],
    ]);
  });
});
