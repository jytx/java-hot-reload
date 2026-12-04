/**
 * @file 假宿主热更新链路「一次热更多个类」的测试：产物按类收集、逐类推日志、逐类取差异
 *
 * 从 mock-pipeline.test.ts 拆出（那个文件已到 300 行的上限）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrepareRequest, TargetProcess } from '../../src/types/run';
import { DEFAULT_MOCK_OPTIONS } from '../../src/dev/mock-config';
import { createMockPipeline } from '../../src/dev/mock-pipeline';
import { MOCK_PROJECT_ROOT, MOCK_SERVER_IDS } from '../../src/dev/mock-data';
import { processesOf } from '../../src/dev/mock-processes';
import { toTargetProcess } from '../../src/core/process-match';
import { makeModule, makeProject, makeServer } from '../helpers';
import { collectEvents, settleWith, type EventCollector } from './mock-helpers';

/** 一次热更的两个类：SaleOrderService 有三个 class（含两个内部类），OrderMapper 只有一个 */
const FIRST_CLASS = 'com.example.demo.order.service.SaleOrderService';
const SECOND_CLASS = 'com.example.demo.order.dao.OrderMapper';

/** 批次号计数器：契约要求批次号由渲染层生成并传入，每次 prepare 换一个 */
let buildSeq = 0;

/**
 * 构造一次热更两个类的准备请求
 * @param previewNodes - 需要取差异的节点
 * @param servers - 目标服务器
 * @returns 准备请求
 */
const makeRequest = (previewNodes: readonly TargetProcess[], servers: ReturnType<typeof makeServer>[]): PrepareRequest => {
  buildSeq += 1;
  const classNames = [FIRST_CLASS, SECOND_CLASS];
  return {
    buildId: `build-${buildSeq}`,
    targetJavaMajorVersion: 8,
    project: makeProject({}),
    module: makeModule({ serverIds: servers.map((server) => server.id) }),
    javaFiles: classNames.map(
      (className) => `${MOCK_PROJECT_ROOT}/demo-order/src/main/java/${className.split('.').join('/')}.java`,
    ),
    classNames,
    servers,
    previewNodes: [...previewNodes],
  };
};

/** 取某台服务器上第一个 demo-order 节点 */
const firstNodeOf = (serverId: string, name: string): TargetProcess =>
  toTargetProcess(serverId, name, processesOf(serverId)[0]);

let collector: EventCollector;

beforeEach(() => {
  vi.useFakeTimers();
  collector = collectEvents();
});

afterEach(() => {
  collector.stop();
  vi.useRealTimers();
});

describe('prepare：多个类', () => {
  it('产物按类收集并带上所属的类，上传与产物日志按全部 class 计数', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);
    const servers = [
      makeServer({ id: MOCK_SERVER_IDS.test1, name: '192.168.1.101' }),
      makeServer({ id: MOCK_SERVER_IDS.test2, name: '192.168.1.102' }),
    ];

    const result = await settleWith(pipeline.prepare(makeRequest([], servers)), 200, 10);

    expect(result.classFiles.map((file) => [file.className, file.name])).toEqual([
      [FIRST_CLASS, 'SaleOrderService.class'],
      [FIRST_CLASS, 'SaleOrderService$1.class'],
      [FIRST_CLASS, 'SaleOrderService$Query.class'],
      [SECOND_CLASS, 'OrderMapper.class'],
    ]);
    expect(result.classFiles[3]?.path).toContain('/demo-order/target/classes/com/example/demo/order/dao/');
    const texts = collector.events.log.map((event) => event.line.text);
    expect(texts.some((text) => text.includes('2 个类共 4 个 class'))).toBe(true);
    expect(texts.some((text) => text.includes('[192.168.1.101] 上传 4 个 class'))).toBe(true);
    // 上传目录名以首个类的简名为前缀
    expect(result.remoteDirs[MOCK_SERVER_IDS.test1]).toMatch(/^\/tmp\/hotdeploy\/SaleOrderService-\d{14}\/$/);
  });

  it('差异预览：每台生产服务器的每个类各一条差异源，带上是哪个类', async () => {
    const prod = makeServer({ id: MOCK_SERVER_IDS.prod1, name: '192.168.1.103', env: '生产', authType: 'privateKey', compareBeforeApply: true });
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);

    const result = await settleWith(pipeline.prepare(makeRequest([firstNodeOf(prod.id, prod.name)], [prod])), 400, 10);

    expect(result.diffs.map((diff) => [diff.className, diff.serverId, diff.ok])).toEqual([
      [FIRST_CLASS, prod.id, true],
      [SECOND_CLASS, prod.id, true],
    ]);
    const texts = collector.events.log.map((event) => event.line.text);
    expect(texts.some((text) => text.includes(`PID 7001 ${FIRST_CLASS} 取差异`))).toBe(true);
    expect(texts.some((text) => text.includes(`PID 7001 ${SECOND_CLASS} 取差异`))).toBe(true);
  });
});

describe('execute：一个节点替换多个类', () => {
  it('每个节点逐类推 sc -d 的日志，一条 retransform 的 size 等于本批次上传的 class 数', async () => {
    const pipeline = createMockPipeline(DEFAULT_MOCK_OPTIONS);
    const server = makeServer({ id: MOCK_SERVER_IDS.test1, name: '192.168.1.101' });
    const prepared = await settleWith(pipeline.prepare(makeRequest([], [server])), 200, 10);
    collector.events.node.length = 0;

    const target = firstNodeOf(server.id, server.name);
    const result = await settleWith(pipeline.execute(prepared.buildId, [target]), 400, 10);

    expect(result.nodes[0]?.status).toBe('ok');
    // size 等于本批次上传的 class 数（与真实链路的校验口径一致）
    expect(result.nodes[0]?.message).toBe('retransform success, size: 4, classes:');
    const nodeLogs = collector.events.log.map((event) => event.line.text);
    expect(nodeLogs.some((text) => text.includes(`${FIRST_CLASS} sc -d → classLoaderHash 18b4aac2`))).toBe(true);
    expect(nodeLogs.some((text) => text.includes(`${SECOND_CLASS} sc -d → classLoaderHash 18b4aac2`))).toBe(true);
  });
});
