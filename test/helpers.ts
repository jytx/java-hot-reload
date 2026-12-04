/**
 * @file 测试辅助：构造各类配置与探测结果（必传覆盖参数，避免默认参数值），以及内存版 dbStorage 假宿主
 *
 * makeXxx 全部基于工厂函数的默认值再合并调用方给的覆盖字段，返回全新对象，测试之间不共享引用。
 */
import type { ServerConfig, ProjectConfig, ModuleBinding, LedgerRecord } from '../src/types/config';
import { createEmptyServer, createEmptyProject, createEmptyModule } from '../src/types/config';
import type { ProbeProcess } from '../src/types/probe';
import type { TargetProcess, NodeResult, PrepareRequest } from '../src/types/run';
import type { HostApi } from '../src/types/host';
import type { HotNode, ServerProbe } from '../src/components/hot/hot-rules';

/** 可手动结束的 Promise，用来在编译上传、节点替换、下载这类异步流程的中途插入操作 */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

/**
 * 造一个可手动结束的 Promise
 * @returns Promise 与它的 resolve / reject
 */
export const deferred = <T>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

/** 基于工厂默认值构造测试服务器（覆盖字段全量合并） */
export const makeServer = (overrides: Partial<ServerConfig>): ServerConfig => ({
  ...createEmptyServer(),
  name: '测试服务器',
  host: '192.168.1.101',
  username: 'root',
  password: 'secret',
  ...overrides,
});

/** 构造测试模块绑定：demo-order 部署到服务器 s1 */
export const makeModule = (overrides: Partial<ModuleBinding>): ModuleBinding => ({
  ...createEmptyModule(),
  moduleDir: 'demo-order',
  processPattern: 'java.*demo-order',
  serverIds: ['s1'],
  ...overrides,
});

/** 构造测试项目：含一个 demo-order 模块 */
export const makeProject = (overrides: Partial<ProjectConfig>): ProjectConfig => ({
  ...createEmptyProject(),
  name: 'DemoProject',
  rootPath: '/Users/dev/code/demo-project',
  mvnPath: '/opt/maven/bin/mvn',
  javaHome: '/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home',
  modules: [makeModule({})],
  ...overrides,
});

/** 构造一个探测到的 java 进程 */
export const makeProbeProcess = (overrides: Partial<ProbeProcess>): ProbeProcess => ({
  pid: 31012,
  user: 'app',
  command: 'java -jar /app/demo/demo-order.jar',
  startedAt: 'Sat Nov 28 09:12:10 2026',
  ...overrides,
});

/** 构造一个目标节点；端口按 20000 + 31012 % 50000 写死，不依赖被测模块 */
export const makeTargetProcess = (overrides: Partial<TargetProcess>): TargetProcess => ({
  serverId: 's1',
  serverName: '测试服务器',
  pid: 31012,
  user: 'app',
  command: 'java -jar /app/demo/demo-order.jar',
  startedAt: 'Sat Nov 28 09:12:10 2026',
  telnetPort: 51012,
  ...overrides,
});

/** 构造一个成功的节点结果 */
export const makeNodeResult = (overrides: Partial<NodeResult>): NodeResult => ({
  process: makeTargetProcess({}),
  status: 'ok',
  classLoaderHash: '18b4aac2',
  message: 'retransform success, size: 3, classes:',
  ...overrides,
});

/** 构造热更新页的一个节点：默认已勾选、待执行 */
export const makeHotNode = (overrides: Partial<HotNode>): HotNode => ({
  target: makeTargetProcess({}),
  selected: true,
  status: 'pending',
  classLoaderHash: null,
  message: '',
  ...overrides,
});

/** 构造一台服务器探测成功的结果：Java 8、装了 Arthas 3.7.3、boot jar 在 */
export const makeServerProbe = (overrides: Partial<ServerProbe>): ServerProbe => ({
  serverId: 's1',
  status: 'ok',
  error: null,
  env: {
    javaVersion: '1.8.0_332',
    arthasVersions: ['3.7.3'],
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
  processes: [],
  ...overrides,
});

/** 构造一条台账记录 */
export const makeLedgerRecord = (overrides: Partial<LedgerRecord>): LedgerRecord => ({
  id: 'ledger-1',
  at: 1793686863000,
  projectId: 'p1',
  projectName: 'DemoProject',
  moduleDir: 'demo-order',
  classNames: ['com.example.demo.order.service.SaleOrderService'],
  classFiles: ['SaleOrderService.class', 'SaleOrderService$1.class'],
  nodes: [makeNodeResult({})],
  durationMs: 38000,
  released: false,
  diffs: [],
  ...overrides,
});

/**
 * 构造一个合法的 PrepareRequest（测试环境，没有需要取差异的节点）
 * @param overrides - 覆盖字段
 * @returns 准备请求
 */
export const makePrepareRequest = (overrides: Partial<PrepareRequest> = {}): PrepareRequest => ({
  buildId: 'build-1',
  targetJavaMajorVersion: 8,
  project: makeProject({}),
  module: makeModule({}),
  javaFiles: ['/Users/dev/code/demo-project/demo-order/src/main/java/com/x/B.java'],
  classNames: ['com.x.B'],
  servers: [makeServer({})],
  previewNodes: [],
  ...overrides,
});

/** 内存版 dbStorage 假宿主：storage 是底层 Map，utools 是装到 window 上的对象 */
export interface DbStorageMock {
  readonly storage: Map<string, unknown>;
  readonly utools: HostApi;
}

/**
 * 安装内存版 dbStorage（window.utools），返回底层 Map 与宿主对象：
 * 测试可以直接往 Map 里预置数据、读取落库结果，或替换宿主上的某个方法
 */
export const installDbStorageMock = (): DbStorageMock => {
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
  };
  window.utools = utools;
  return { storage, utools };
};
