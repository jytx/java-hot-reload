/**
 * @file 假宿主热更新链路测试：prepare / execute / cancelRun 的行为与事件形状（实施约定 §3.1、§6）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrepareRequest, RunLogEvent, TargetProcess } from '../../src/types/run';
import { DEFAULT_MOCK_OPTIONS } from '../../src/dev/mock-config';
import { CANCELLED_MESSAGE, createMockPipeline } from '../../src/dev/mock-pipeline';
import { MOCK_JAVA_FILE, MOCK_SERVER_IDS, RETRANSFORM_ERROR } from '../../src/dev/mock-data';
import { processesOf } from '../../src/dev/mock-processes';
import { matchProcesses, toTargetProcess } from '../../src/core/process-match';
import { makeModule, makeProject, makeServer } from '../helpers';
import { collectEvents, keysOf, settleWith, tick, type EventCollector } from './mock-helpers';

const CLASS_NAME = 'com.example.demo.order.service.SaleOrderService';
const SUCCESS = 'retransform success, size: 3, classes:';

/** 批次号计数器：契约要求批次号由渲染层生成并传入，每次 prepare 换一个 */
let buildSeq = 0;

/** 两台测试服务器 */
const testServers = [
  makeServer({ id: MOCK_SERVER_IDS.test1, name: '192.168.1.101' }),
  makeServer({ id: MOCK_SERVER_IDS.test2, name: '192.168.1.102' }),
];

/** 构造准备请求（只热更 SaleOrderService 一个类；多个类的用例在 mock-pipeline-multi-class.test.ts）：生产节点（需要取差异的）由调用方给出 */
const makeRequest = (previewNodes: readonly TargetProcess[], servers = testServers): PrepareRequest => {
  buildSeq += 1;
  return {
    buildId: `build-${buildSeq}`,
    targetJavaMajorVersion: 8,
    project: makeProject({}),
    module: makeModule({ serverIds: servers.map((server) => server.id) }),
    javaFiles: [MOCK_JAVA_FILE],
    classNames: [CLASS_NAME],
    servers,
    previewNodes: [...previewNodes],
  };
};

/** 与真实流程一致：逐台服务器取进程表，按进程特征筛选，再转成目标节点 */
const targetsOf = (serverIds: readonly string[]): TargetProcess[] =>
  serverIds.flatMap((serverId) =>
    matchProcesses(processesOf(serverId), 'java.*demo-order').map((proc) =>
      toTargetProcess(serverId, serverNameOf(serverId), proc),
    ),
  );

/** 服务器 id → 名称：预置服务器的名称就是主机地址 */
const serverNameOf = (serverId: string): string =>
  serverId === MOCK_SERVER_IDS.test1
    ? '192.168.1.101'
    : serverId === MOCK_SERVER_IDS.test2
      ? '192.168.1.102'
      : serverId === MOCK_SERVER_IDS.prod1
        ? '192.168.1.103'
        : '192.168.1.104';

/** 五个节点：101 两个、102 三个 */
const ALL_TARGETS: readonly TargetProcess[] = targetsOf([MOCK_SERVER_IDS.test1, MOCK_SERVER_IDS.test2]);

/** 读差异样本（骨架复制到 test/fixtures 的那一份；路径相对插件根目录，vitest 的工作目录就是它） */
const readFixture = (name: string): string =>
  readFileSync(path.resolve(process.cwd(), 'test/fixtures/arthas/diff', name), 'utf8').trim();

let collector: EventCollector;

beforeEach(() => {
  vi.useFakeTimers();
  collector = collectEvents();
});

afterEach(() => {
  collector.stop();
  vi.useRealTimers();
});

describe('prepare', () => {
  it('测试环境不取差异：逐步推 hr:log，返回 PrepareResult 的全部字段', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);
    const result = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);

    expect(result.majorVersion).toBe(52);
    expect(result.classFiles.map((file) => [file.className, file.name])).toEqual([
      [CLASS_NAME, 'SaleOrderService.class'],
      [CLASS_NAME, 'SaleOrderService$1.class'],
      [CLASS_NAME, 'SaleOrderService$Query.class'],
    ]);
    expect(result.classFiles[0].path).toContain('/demo-order/target/classes/com/example/demo/order/service/');
    expect(Object.keys(result.remoteDirs).sort()).toEqual([MOCK_SERVER_IDS.test1, MOCK_SERVER_IDS.test2]);
    expect(result.remoteDirs[MOCK_SERVER_IDS.test1]).toMatch(/^\/tmp\/hotdeploy\/SaleOrderService-\d{14}\/$/);
    expect(result.failedServers).toEqual([]);
    expect(result.diffs).toEqual([]);

    // 事件形状：hr:log 的 detail 只有 buildId 与 line，line 只有 time / level / text
    expect(collector.events.log.length).toBeGreaterThan(5);
    for (const event of collector.events.log) {
      expect(keysOf(event)).toEqual(['buildId', 'line']);
      expect(keysOf(event.line)).toEqual(['level', 'text', 'time']);
      expect(event.buildId).toBe(result.buildId);
    }
    const texts = collector.events.log.map((event) => event.line.text);
    expect(texts[0]).toContain('编译 demo-order');
    expect(texts.some((text) => text.includes('[192.168.1.101] 上传 3 个 class'))).toBe(true);
    expect(texts.some((text) => text.includes('[192.168.1.102] 上传 3 个 class'))).toBe(true);
    expect(collector.events.node).toEqual([]);
    expect(collector.events.download).toEqual([]);
  });

  it('diff-error：第 2 台生产服务器取差异失败，第 1 台返回样本源码', async () => {
    const prodA = makeServer({ id: MOCK_SERVER_IDS.prod1, name: '192.168.1.103', env: '生产', authType: 'privateKey', compareBeforeApply: true });
    const prodB = makeServer({ id: MOCK_SERVER_IDS.prod2, name: '192.168.1.104', host: '192.168.1.104', env: '生产', compareBeforeApply: true });
    const previewNodes = [prodA, prodB].map((server) => toTargetProcess(server.id, server.name, processesOf(server.id)[0]));
    const pipeline = createMockPipeline({ ...DEFAULT_MOCK_OPTIONS, scenario: 'diff-error' });

    const result = await settleWith(pipeline.prepare(makeRequest(previewNodes, [prodA, prodB])), 400, 10);

    expect(result.diffs).toHaveLength(2);
    expect(result.diffs[0]).toMatchObject({ serverId: prodA.id, serverName: '192.168.1.103', pid: 7001, ok: true, error: null });
    expect(result.diffs[0].oldSource).toBe(readFixture('current-source.txt'));
    expect(result.diffs[0].newSource).toBe(readFixture('local-source.txt'));
    expect(result.diffs[1]).toMatchObject({ serverId: prodB.id, serverName: '192.168.1.104', ok: false, oldSource: '', newSource: '' });
    expect(result.diffs[1].error).not.toBeNull();
    // 失败不阻断：prepare 照常完成，并留下 error 级日志
    expect(collector.events.log.filter((event) => event.line.level === 'error')).toHaveLength(1);
  });

  it('同一台生产服务器的多个节点只出一条差异（§5.6：每台服务器取第一个选中节点）', async () => {
    const prod = makeServer({ id: MOCK_SERVER_IDS.prod1, name: '192.168.1.103', env: '生产', authType: 'privateKey', compareBeforeApply: true });
    // 同一台生产服务器的两个节点
    const nodeA = toTargetProcess(prod.id, prod.name, processesOf(prod.id)[0]);
    const nodeB = toTargetProcess(prod.id, prod.name, { ...processesOf(prod.id)[0], pid: 7002 });
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);

    const result = await settleWith(pipeline.prepare(makeRequest([nodeA, nodeB], [prod])), 400, 10);

    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0].serverId).toBe(prod.id);
    expect(result.diffs[0].pid).toBe(nodeA.pid);
  });

  it('fail=upload：上传失败的服务器不执行（execute 只处理上传成功的服务器上的节点）', async () => {
    const pipeline = createMockPipeline({ ...DEFAULT_MOCK_OPTIONS, failure: 'upload' });
    const prepared = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);

    // 最后一台服务器上传失败
    expect(prepared.failedServers).toHaveLength(1);
    const failedId = prepared.failedServers[0].serverId;

    const targets = [
      toTargetProcess(MOCK_SERVER_IDS.test1, '192.168.1.101', processesOf(MOCK_SERVER_IDS.test1)[0]),
      toTargetProcess(failedId, '192.168.1.102', processesOf(MOCK_SERVER_IDS.test2)[0]),
    ];
    const result = await settleWith(pipeline.execute(prepared.buildId, targets), 400, 10);

    expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'skipped']);
  });

  it('fail=compile：prepare 以「编译失败」拒绝，且不留批次登记', async () => {
    const pipeline = createMockPipeline({ ...DEFAULT_MOCK_OPTIONS, failure: 'compile' });
    const request = makeRequest([]);

    await expect(settleWith(pipeline.prepare(request), 200, 10)).rejects.toThrow('编译失败');
    expect(collector.events.log.some((event) => event.line.level === 'error')).toBe(true);
    // 失败的批次不留登记：之后拿它调 execute 会得到「未知的批次号」
    await expect(settleWith(pipeline.execute(request.buildId, [...ALL_TARGETS]), 10, 10)).rejects.toThrow('未知的批次号');
  });

  it('fail=upload：prepare 照常完成，但最后一台服务器进 failedServers', async () => {
    const pipeline = createMockPipeline({ ...DEFAULT_MOCK_OPTIONS, failure: 'upload' });

    const result = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);

    expect(result.failedServers).toHaveLength(1);
    expect(result.failedServers[0].serverId).toBe(MOCK_SERVER_IDS.test2);
    expect(result.failedServers[0].error).toContain('上传失败');
    // 其余服务器照常上传成功
    expect(Object.keys(result.remoteDirs)).toEqual([MOCK_SERVER_IDS.test1]);
  });
});

describe('execute', () => {
  it('默认全部成功：每个节点 running → ok 各推一次 hr:node', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);
    const prepared = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);
    collector.events.node.length = 0;

    const result = await settleWith(pipeline.execute(prepared.buildId, [...ALL_TARGETS]), 400, 10);

    expect(ALL_TARGETS).toHaveLength(5);
    expect(result.cancelled).toBe(false);
    expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(result.nodes.every((node) => node.classLoaderHash === '18b4aac2' && node.message === SUCCESS)).toBe(true);
    expect(result.nodes[0].process).toEqual(ALL_TARGETS[0]);

    expect(collector.events.node.map((event) => event.node.status)).toEqual([
      'running', 'ok', 'running', 'ok', 'running', 'ok', 'running', 'ok', 'running', 'ok',
    ]);
    for (const event of collector.events.node) {
      expect(keysOf(event)).toEqual(['buildId', 'node']);
      expect(keysOf(event.node)).toEqual(['classLoaderHash', 'message', 'process', 'status']);
      expect(event.buildId).toBe(prepared.buildId);
    }
    const texts = collector.events.log.map((event) => event.line.text);
    expect(texts).toContain(`[192.168.1.101] PID 31012  ${CLASS_NAME} sc -d → classLoaderHash 18b4aac2`);
  });

  it('fail 场景：PID 8902 的节点失败即停，其后的节点置为未执行', async () => {
    const pipeline = createMockPipeline({ ...DEFAULT_MOCK_OPTIONS, scenario: 'fail' });
    const prepared = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);

    const first = await settleWith(pipeline.execute(prepared.buildId, [...ALL_TARGETS]), 400, 10);

    expect(first.nodes.map((node) => node.status)).toEqual(['ok', 'ok', 'ok', 'failed', 'skipped']);
    expect(first.nodes[3].message).toBe(RETRANSFORM_ERROR);
    expect(first.nodes[3].process.pid).toBe(8902);
    expect(first.nodes[3].classLoaderHash).toBeNull();
    expect(first.nodes[4]).toMatchObject({ status: 'skipped', classLoaderHash: null, message: '' });
    expect(first.cancelled).toBe(false);
    expect(collector.events.node.map((event) => event.node.status)).toEqual([
      'running', 'ok', 'running', 'ok', 'running', 'ok', 'running', 'failed', 'skipped',
    ]);

    // 契约 §3.1：execute 结束后清除批次登记，同一个批次号不能再 execute
    await expect(settleWith(pipeline.execute(prepared.buildId, [...ALL_TARGETS]), 10, 10)).rejects.toThrow('未知的批次号');

    // 「重试未完成节点」：按约定重新走一遍流程（新批次号）。失败的是固定的那个 PID，
    // 重试同一批节点仍会失败——真实链路也是这样（除非代码已经改好）
    const unfinished = first.nodes.filter((node) => node.status !== 'ok').map((node) => node.process);
    const retried = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);
    const retry = await settleWith(pipeline.execute(retried.buildId, unfinished), 400, 10);
    expect(retry.nodes.map((node) => node.status)).toEqual(['failed', 'skipped']);
    expect(retry.cancelled).toBe(false);
  });

  it('fail 场景：失败的是固定的那个进程，与节点顺序和勾选集合无关', async () => {
    const pipeline = createMockPipeline({ ...DEFAULT_MOCK_OPTIONS, scenario: 'fail' });
    const prepared = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);

    // 把节点顺序倒过来：失败的仍然是 PID 8902 那个节点
    const reversed = [...ALL_TARGETS].reverse();
    const result = await settleWith(pipeline.execute(prepared.buildId, reversed), 400, 10);

    const failed = result.nodes.filter((node) => node.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].process.pid).toBe(8902);
  });

  it('未知的批次号以 reject 报错', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);
    await expect(settleWith(pipeline.execute('no-such-build', [...ALL_TARGETS]), 10, 10)).rejects.toThrow('未知的批次号');
  });

  it('节点循环中取消：当前节点做完即停，其余未执行，cancelled 为 true', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);
    const prepared = await settleWith(pipeline.prepare(makeRequest([])), 200, 10);

    const running = pipeline.execute(prepared.buildId, [...ALL_TARGETS]);
    await tick(300); // 第 1 个节点已完成，第 2 个节点执行中
    expect(collector.events.node.at(-1)?.node.status).toBe('running');
    pipeline.cancelRun(prepared.buildId);
    const result = await settleWith(running, 400, 10);

    expect(result.cancelled).toBe(true);
    expect(result.nodes.map((node) => node.status)).toEqual(['ok', 'ok', 'skipped', 'skipped', 'skipped']);
  });
});

describe('cancelRun 在编译期间', () => {
  it('上传期间取消：上传做完就停，prepare 以「已取消」拒绝，不再往后走', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);
    const preparing = pipeline.prepare(makeRequest([]));
    // 推进到上传已经开始（「上传 N 个 class」这一行已推送），此时编译早已结束
    const uploadLogOf = (): RunLogEvent | undefined =>
      collector.events.log.find((event) => event.line.text.includes('上传'));
    for (let step = 0; step < 100 && uploadLogOf() === undefined; step += 1) await tick(10);
    const uploadLog = uploadLogOf();
    if (uploadLog === undefined) throw new Error('推进 100 步后上传还没开始');
    pipeline.cancelRun(uploadLog.buildId);
    await expect(settleWith(preparing, 400, 10)).rejects.toThrow(CANCELLED_MESSAGE);
    // 上传之后的「N 个类共 N 个 class」那行没有推送：确实在上传做完时就停了
    expect(collector.events.log.some((event) => event.line.text.includes('个 class，主版本号'))).toBe(false);
  });

  it('prepare 以「已取消」拒绝，之后该批次不能执行', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);

    const preparing = pipeline.prepare(makeRequest([]));
    await tick(5); // 第一行编译日志已推送：buildId 从请求里拿（渲染层也是这样做的）
    const buildId = collector.events.log[0].buildId;
    pipeline.cancelRun(buildId);
    await expect(settleWith(preparing, 100, 10)).rejects.toThrow(CANCELLED_MESSAGE);

    await expect(settleWith(pipeline.execute(buildId, [...ALL_TARGETS]), 10, 10)).rejects.toThrow('未知的批次号');
  });
});
