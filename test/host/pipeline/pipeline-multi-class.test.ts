/**
 * @file 一次热更多个类的链路单测：产物按包路径上传、差异预览逐类、按 classLoaderHash 分组替换
 *
 * 范围限定在同一个模块的多个文件（见 discuss/java-hot-reload-多文件热更.md）。
 */
// import 顺序要紧：假 SSH 与假编译进程都要在被测模块之前装上
import { fakeSsh } from '../fake-ssh.js';
import { fakeBuild } from '../fake-build.js';
import { execute, prepare } from '../../../public/host/pipeline.js';
import { classPathsOf, hashGroupsOf, hashTextOf } from '../../../public/host/arthas/node-runner.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { addClass, collectEvents, makeProjectRoot, makeResponder, makeServer, makeTarget, type ResponderOptions } from './pipeline-helpers.js';

/** 默认的远端应答开关 */
const DEFAULT_OPTIONS: ResponderOptions = {
  mkdirFailsOn: [],
  classNotLoaded: false,
  retransformFails: false,
  dumpFails: false,
};

/** 一次热更的两个类 */
const CLASS_A = 'com.x.A';
const CLASS_B = 'com.y.order.SaleOrderService';

/** 两个类各自的 classLoaderHash（样本文本是 70dea4e） */
const HASH_A = '70dea4e';
const HASH_B = '1b6d358';

/**
 * 造一个带两个类产物的临时工程
 * @returns 工程根目录
 */
const makeTwoClassRoot = async (): Promise<string> => {
  const root = await makeProjectRoot(52);
  await addClass(root, CLASS_B, 52);
  // B 带一个内部类：成组替换
  await addClass(root, `${CLASS_B}$Query`, 52);
  return root;
};

/**
 * 造一个准备请求（编译方式用 mvn，这一组用例只关心收集之后的几步）
 * @param rootPath - 工程根目录
 * @param classNames - 要热更的类全名
 * @param overrides - 覆盖字段
 * @returns 准备请求
 */
const makeRequest = (rootPath: string, classNames: string[], overrides: Record<string, unknown> = {}) => ({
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
  javaFiles: classNames.map((className) => `${rootPath}/demo-order/src/main/java/${className.split('.').join('/')}.java`),
  classNames,
  servers: [makeServer({})],
  previewNodes: [],
  ...overrides,
});

beforeEach(() => {
  fakeSsh.reset();
  fakeBuild.reset();
  fakeSsh.respond = makeResponder(DEFAULT_OPTIONS);
});

describe('prepare：多个类的产物', () => {
  it('产物按包路径上传到批次目录下，不同包的同名类不会互相覆盖；目录名以首个类的简名为前缀', async () => {
    const root = await makeTwoClassRoot();
    const result = await prepare(makeRequest(root, [CLASS_A, CLASS_B]));
    expect(result.classFiles.map((file) => [file.className, file.name])).toEqual([
      [CLASS_A, 'A.class'],
      [CLASS_B, 'SaleOrderService.class'],
      [CLASS_B, 'SaleOrderService$Query.class'],
    ]);
    const written = fakeSsh.commands.filter((command) => command.startsWith('cat > ')).map((command) => command.slice("cat > '".length, -1));
    const remoteDir = /** @type {string} */ (result.remoteDirs.s1);
    expect(remoteDir).toContain('/tmp/hotdeploy-a/A-');
    expect(written).toEqual([
      `${remoteDir}/com/x/A.class`,
      `${remoteDir}/com/y/order/SaleOrderService.class`,
      `${remoteDir}/com/y/order/SaleOrderService$Query.class`,
    ]);
    // 子目录在批次目录建好之后才建
    const batchIndex = fakeSsh.commands.findIndex((command) => command.startsWith(`mkdir '${remoteDir}'`));
    const subIndex = fakeSsh.commands.findIndex((command) => command.startsWith(`mkdir -p '${remoteDir}/com/x'`));
    expect(batchIndex).toBeGreaterThanOrEqual(0);
    expect(subIndex).toBeGreaterThan(batchIndex);
  });

  it('同一个类被列了两遍时产物只收集一份', async () => {
    const root = await makeProjectRoot(52);
    const result = await prepare(makeRequest(root, [CLASS_A, CLASS_A]));
    expect(result.classFiles).toHaveLength(1);
  });

  it('差异预览逐类取：每个类一条差异源，带上是哪个类', async () => {
    const root = await makeTwoClassRoot();
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, hashByClass: { [CLASS_A]: HASH_A, [CLASS_B]: HASH_B } });
    const result = await prepare(
      makeRequest(root, [CLASS_A, CLASS_B], {
        servers: [makeServer({ id: 's1', env: 'prod' })],
        previewNodes: [makeTarget({ serverId: 's1' })],
      }),
    );
    expect(result.diffs.map((diff) => [diff.className, diff.ok])).toEqual([
      [CLASS_A, true],
      [CLASS_B, true],
    ]);
    // 两个类各取了一次 hash、各 dump 一次、各找一次落盘文件
    expect(fakeSsh.commands.filter((command) => command.includes(`sc -d ${CLASS_A}`))).toHaveLength(1);
    expect(fakeSsh.commands.filter((command) => command.includes(`sc -d ${CLASS_B}`))).toHaveLength(1);
    expect(fakeSsh.commands.filter((command) => command.includes('dump -c '))).toHaveLength(2);
    expect(fakeSsh.commands.filter((command) => command.includes(' -type f -path '))).toHaveLength(2);
    const remoteDir = /** @type {string} */ (result.remoteDirs.s1);
    // 两端各反编译一次（落盘的当前运行版本、按包路径放的新 class）：两个类共四次
    expect(fakeSsh.commands.filter((command) => command.includes('HrDecompile "$5"'))).toHaveLength(4);
    expect(fakeSsh.commands.some((command) => command.includes(`'${remoteDir}/com/y/order/SaleOrderService.class'`))).toBe(true);
  });

  it('差异预览里某个类失败不阻断：只有那一条记为失败，其余类照常', async () => {
    const root = await makeTwoClassRoot();
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, dumpFailsOn: [CLASS_B] });
    const result = await prepare(
      makeRequest(root, [CLASS_A, CLASS_B], {
        servers: [makeServer({ id: 's1', env: 'prod' })],
        previewNodes: [makeTarget({ serverId: 's1' })],
      }),
    );
    expect(result.diffs.map((diff) => [diff.className, diff.ok])).toEqual([
      [CLASS_A, true],
      [CLASS_B, false],
    ]);
    expect(result.diffs[1]?.error).toContain('dump');
  });

  it('多个类里有一个没编译出来时整批不上传', async () => {
    const root = await makeProjectRoot(52);
    await expect(prepare(makeRequest(root, [CLASS_A, CLASS_B]))).rejects.toThrow(`未找到编译产物`);
    expect(fakeSsh.commands.some((command) => command.startsWith('cat > '))).toBe(false);
  });
});

describe('execute：一个节点替换多个类', () => {
  it('同一个 ClassLoader 下的多个类合并成一条 retransform，size 等于全部 class 数', async () => {
    const root = await makeTwoClassRoot();
    // 远端按命令引用的 class 数回答 size：三个文件就是 3
    await prepare(makeRequest(root, [CLASS_A, CLASS_B]));
    const result = await execute('build-1', [makeTarget({ pid: 93015 })]);
    expect(result.nodes[0]?.status).toBe('ok');
    expect(result.nodes[0]?.classLoaderHash).toBe(HASH_A);
    const commands = fakeSsh.commands.filter((command) => command.includes('retransform -c'));
    expect(commands).toHaveLength(1);
    // 一条命令带上三个 class 文件（B 的内部类成组替换）
    expect(commands[0]?.match(/\.class'/g)).toHaveLength(3);
    expect(commands[0]).toContain(`/com/x/A.class'`);
    expect(commands[0]).toContain(`/com/y/order/SaleOrderService$Query.class'`);
  });

  it('不同 ClassLoader 加载的类按 hash 分成两条 retransform，各用各的 hash', async () => {
    const root = await makeTwoClassRoot();
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, hashByClass: { [CLASS_A]: HASH_A, [CLASS_B]: HASH_B } });
    await prepare(makeRequest(root, [CLASS_A, CLASS_B]));
    const result = await execute('build-1', [makeTarget({ pid: 93015 })]);
    expect(result.nodes[0]?.status).toBe('ok');
    // 两个类两个 hash：节点结果里都记下来
    expect(result.nodes[0]?.classLoaderHash).toBe(`${HASH_A}、${HASH_B}`);
    const commands = fakeSsh.commands.filter((command) => command.includes('retransform -c'));
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain(`retransform -c ${HASH_A} `);
    expect(commands[0]).toContain(`/com/x/A.class'`);
    expect(commands[1]).toContain(`retransform -c ${HASH_B} `);
    // B 与它的内部类在同一个 hash 下
    expect(commands[1]?.match(/\.class'/g)).toHaveLength(2);
  });

  it('有一个类没被加载时一个都不替换：先取完全部 hash 才开始 retransform', async () => {
    const root = await makeTwoClassRoot();
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, notLoadedClasses: [CLASS_B] });
    await prepare(makeRequest(root, [CLASS_A, CLASS_B]));
    const result = await execute('build-1', [makeTarget({ pid: 93015 })]);
    expect(result.nodes[0]?.status).toBe('failed');
    expect(result.nodes[0]?.message).toContain(`${CLASS_B} 未被加载`);
    // A 的 hash 取到了，但一条 retransform 都没发：目标 JVM 里不能一半新一半旧
    expect(fakeSsh.commands.some((command) => command.includes(`sc -d ${CLASS_A}'`))).toBe(true);
    expect(fakeSsh.commands.some((command) => command.includes('retransform -c'))).toBe(false);
    expect(result.nodes[0]?.classLoaderHash).toBe(HASH_A);
  });

  it('第一组替换失败后第二组不再替换，节点失败，后面的节点 skipped', async () => {
    const root = await makeTwoClassRoot();
    // 只有 hash 为 HASH_A 的那一条 retransform 失败
    const baseResponder = makeResponder({ ...DEFAULT_OPTIONS, hashByClass: { [CLASS_A]: HASH_A, [CLASS_B]: HASH_B } });
    fakeSsh.respond = (command: string) =>
      command.includes(`retransform -c ${HASH_A} `) ? makeResponder({ ...DEFAULT_OPTIONS, retransformFails: true })(command) : baseResponder(command);
    await prepare(makeRequest(root, [CLASS_A, CLASS_B]));
    const result = await execute('build-1', [makeTarget({ pid: 93015 }), makeTarget({ pid: 93016 })]);
    expect(result.nodes.map((node) => node.status)).toEqual(['failed', 'skipped']);
    // 失败即停：B 那一组没有下发
    expect(fakeSsh.commands.some((command) => command.includes(`retransform -c ${HASH_B} `))).toBe(false);
  });

  it('替换的 size 与这一条命令的 class 数不符时判为失败', async () => {
    const root = await makeTwoClassRoot();
    // 同一个 hash 下的三个 class，远端却只报替换了 2 个
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, retransformSize: 2 });
    await prepare(makeRequest(root, [CLASS_A, CLASS_B]));
    const result = await execute('build-1', [makeTarget({ pid: 93015 })]);
    expect(result.nodes[0]?.status).toBe('failed');
    expect(result.nodes[0]?.message).toContain('size: 2');
  });

  it('每个类的 sc 与 retransform 输出都进日志，看得出哪个类用了哪个 hash', async () => {
    const root = await makeTwoClassRoot();
    fakeSsh.respond = makeResponder({ ...DEFAULT_OPTIONS, hashByClass: { [CLASS_A]: HASH_A, [CLASS_B]: HASH_B } });
    await prepare(makeRequest(root, [CLASS_A, CLASS_B]));
    const events = collectEvents();
    try {
      await execute('build-1', [makeTarget({ pid: 93015 })]);
    } finally {
      events.stop();
    }
    const texts = events.logs.map((item) => item.line.text);
    expect(texts.some((text) => text.includes(`${CLASS_A} sc -d → classLoaderHash ${HASH_A}`))).toBe(true);
    expect(texts.some((text) => text.includes(`${CLASS_B} sc -d → classLoaderHash ${HASH_B}`))).toBe(true);
  });
});

describe('替换的分组规则（纯函数）', () => {
  it('按 hash 首次出现的顺序分组，同一个 hash 下的类并到一起', () => {
    expect(
      hashGroupsOf([
        { className: 'a.A', hash: 'h1' },
        { className: 'b.B', hash: 'h2' },
        { className: 'c.C', hash: 'h1' },
      ]),
    ).toEqual([
      { hash: 'h1', classNames: ['a.A', 'c.C'] },
      { hash: 'h2', classNames: ['b.B'] },
    ]);
  });

  it('一组类的远端路径只取这一组里各个类的产物', () => {
    const context = {
      classFiles: [
        { className: 'a.A', name: 'A.class', path: '/b/A.class', size: 1 },
        { className: 'b.B', name: 'B.class', path: '/b/B.class', size: 1 },
        { className: 'b.B', name: 'B$1.class', path: '/b/B$1.class', size: 1 },
      ],
    };
    expect(classPathsOf(context, '/tmp/x', ['b.B'])).toEqual(['/tmp/x/b/B.class', '/tmp/x/b/B$1.class']);
  });

  it('节点结果里的 hash：一个就是它本身，多个用「、」连接且去重；一个都没有时为 null', () => {
    expect(hashTextOf(['h1'])).toBe('h1');
    expect(hashTextOf(['h1', 'h2', 'h1'])).toBe('h1、h2');
    expect(hashTextOf([])).toBeNull();
  });
});
