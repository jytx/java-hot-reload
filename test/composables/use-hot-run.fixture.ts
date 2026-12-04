/**
 * @file 热更新页状态机测试的公共装置（假宿主 + 预置数据）
 *
 * 单测文件超过 300 行就要拆：把「装假宿主、造预置数据」这部分放到这里，
 * 两个测试文件（选文件与识别 / 执行与台账）各自引入。
 */
import { vi, type Mock } from 'vitest';
import { useConfig } from '../../src/composables/useConfig';
import { useProbe } from '../../src/composables/useProbe';
import type { HotRunStore } from '../../src/composables/useHotRun';
import { makeModule, makeProject, makeServer } from '../helpers';
import type { ServerConfig, ProjectConfig } from '../../src/types/config';
import type { HostApi } from '../../src/types/host';
import type { ProbeProcess, ServerEnvInfo } from '../../src/types/probe';
import type { ExecuteResult, PrepareResult, TargetProcess } from '../../src/types/run';

/** 工程根目录与示例文件 */
export const ROOT = '/Users/dev/code/demo-project';
export const SAMPLE = `${ROOT}/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java`;
/** 与 SAMPLE 同在 demo-order 模块的另一个文件（一次热更多个文件的用例用） */
export const SAMPLE_2 = `${ROOT}/demo-order/src/main/java/com/example/demo/order/dao/OrderMapper.java`;
/** 另一个模块（demo-base）下的文件：一次只能热更同一个模块，它不能与 SAMPLE 一起选 */
export const SAMPLE_OTHER_MODULE = `${ROOT}/demo-base/src/main/java/com/example/base/menu/service/MenuService.java`;

/** SAMPLE 与 SAMPLE_2 的类全名 */
export const SAMPLE_CLASS = 'com.example.demo.order.service.SaleOrderService';
export const SAMPLE_2_CLASS = 'com.example.demo.order.dao.OrderMapper';

/** 服务器上探测到的进程：两个 demo 节点、一个 base 节点 */
export const PROCESSES: ProbeProcess[] = [
  { pid: 31012, user: 'app', command: 'java -jar /app/demo/demo-order.jar', startedAt: 'Sat Nov 28 09:12:10 2026' },
  { pid: 31055, user: 'app', command: 'java -jar /app/demo-2/demo-order.jar', startedAt: 'Sat Nov 28 09:12:41 2026' },
  { pid: 22031, user: 'app', command: 'java -jar /app/base/demo-base.jar', startedAt: 'Sat Nov 28 09:13:05 2026' },
];

/** 探测到的远端环境 */
export const ENV: ServerEnvInfo = {
  javaVersion: '1.8.0_332',
  arthasVersions: ['3.7.3'],
  bootJarExists: true,
  bootJarMajorVersion: 3,
  hasUnzip: true,
  hasJar: true,
};

/** 预置的服务器与项目 */
export const servers: ServerConfig[] = [
  makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: 'test' }),
];

export const projects: ProjectConfig[] = [
  makeProject({
    id: 'p1',
    name: 'DemoProject',
    rootPath: ROOT,
    modules: [makeModule({ id: 'm1', moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1'] })],
  }),
];

/** prepare 的返回值（成功路径）：SAMPLE 这一个类的产物 */
export const makePrepareResult = (): PrepareResult => ({
  buildId: 'build-1',
  classFiles: [
    { className: SAMPLE_CLASS, name: 'SaleOrderService.class', path: `${ROOT}/demo-order/target/classes/A.class`, size: 100 },
    { className: SAMPLE_CLASS, name: 'SaleOrderService$1.class', path: `${ROOT}/demo-order/target/classes/A$1.class`, size: 50 },
  ],
  majorVersion: 52,
  remoteDirs: { s1: '/tmp/hotdeploy/SaleOrderService-202612021021-abc/' },
  failedServers: [],
  diffs: [],
});

/** execute 的返回值：按目标节点给结果，failingPid 不为空时那个节点失败 */
export const makeExecuteResult = (
  targets: readonly TargetProcess[],
  failingPid: number | null,
): ExecuteResult => {
  const failingIndex = failingPid === null ? -1 : targets.findIndex((target) => target.pid === failingPid);
  const nodes = targets.map((target, index) => {
    const status = index === failingIndex ? ('failed' as const) : index > failingIndex && failingIndex >= 0 ? ('skipped' as const) : ('ok' as const);
    return {
      process: { ...target },
      status,
      classLoaderHash: status === 'ok' ? '18b4aac2' : null,
      message:
        status === 'failed'
          ? 'retransform error! attempted to add a method'
          : status === 'skipped'
            ? '前序节点失败，未执行'
            : 'retransform success, size: 2, classes:',
    };
  });
  return { nodes, cancelled: false };
};

/**
 * 选完文件再勾选服务器并探测
 *
 * 现在的交互是：选文件只列出模块绑定的服务器，不连服务器；用户勾选哪台才探测哪台。
 * 大多数用例要的是「有节点可用」，所以这里把这两步合起来做。
 * @param hot - 热更新页的状态与动作
 * @param paths - 要选的文件路径（多个每行一个）
 */
export const submitAndProbe = async (hot: HotRunStore, paths: string): Promise<void> => {
  await hot.submit(paths);
  await hot.selectAll();
};

/** 装好的假宿主 */
export interface HotHostMock {
  /** 剪贴板 */
  readonly readClipboard: Mock;
  /** 文件是否存在 */
  readonly fileExists: Mock;
  /** 读一个文本文件的内容 */
  readonly readTextFile: Mock;
  /** 探测 */
  readonly probe: Mock;
  /** 编译上传 */
  readonly prepare: Mock;
  /** 逐节点替换 */
  readonly execute: Mock;
  /** 中止 */
  readonly cancelRun: Mock;
  /** 放弃批次（只取差异不执行的那一轮会调它） */
  readonly discardRun: Mock;
  /** 系统通知 */
  readonly notify: Mock;
  /** 宿主平台对象（个别用例要替换其中的能力） */
  readonly utools: HostApi;
}

/**
 * 装上假宿主并预置服务器与项目
 * @returns 各个能力的 mock
 */
export const installHotHost = (): HotHostMock => {
  const readClipboard: Mock = vi.fn().mockReturnValue('');
  const fileExists: Mock = vi.fn().mockResolvedValue(true);
  const readTextFile: Mock = vi.fn().mockResolvedValue(null);
  const probe: Mock = vi.fn().mockResolvedValue({ ok: true, processes: PROCESSES, env: ENV });
  const prepare: Mock = vi
    .fn()
    .mockImplementation(async (req: { buildId: string }) => ({
      ...makePrepareResult(),
      buildId: req.buildId,
    }));
  const execute: Mock = vi
    .fn()
    .mockImplementation(async (_buildId: string, targets: readonly TargetProcess[]) =>
      makeExecuteResult(targets, null),
    );
  const cancelRun: Mock = vi.fn();
  const discardRun: Mock = vi.fn();
  const notify: Mock = vi.fn();

  const storage = new Map<string, unknown>();
  const utools: HostApi = {
    dbStorage: {
      getItem: (key: string): unknown => storage.get(key) ?? null,
      setItem: (key: string, value: unknown): void => {
        storage.set(key, value);
      },
      removeItem: (key: string): void => {
        storage.delete(key);
      },
    },
    showNotification: notify,
  };
  window.utools = utools;
  window.services = {
    readClipboard,
    fileExists,
    readTextFile,
    probe,
    prepare,
    execute,
    cancelRun,
    discardRun,
  } as unknown as NonNullable<typeof window.services>;

  const config = useConfig();
  config.saveServers(servers);
  config.saveProjects(projects);
  config.saveLedger([]);
  useProbe().invalidateAll();

  return { readClipboard, fileExists, readTextFile, probe, prepare, execute, cancelRun, discardRun, notify, utools };
};
