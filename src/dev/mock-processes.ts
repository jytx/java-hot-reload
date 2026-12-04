/**
 * @file 假宿主里各服务器的运行期镜像（仅开发环境）：java 进程、classLoaderHash、环境、已装 Arthas 版本、台账
 *
 * 进程号与命令行取自布局图的示意数据。预置服务器各有自己的进程表；界面上新增的服务器没有预置数据，
 * 统一给一组通用进程，保证「新增 → 安装 Arthas → 热更新」整条链路走得通。
 * 台账引用进程表里的进程（节点结果要带完整的 TargetProcess），所以与进程表放在同一个文件。
 */
import type { LedgerRecord } from '../types/config';
import type { ProbeProcess, ServerEnvInfo } from '../types/probe';
import type { NodeResult } from '../types/run';
import { toTargetProcess } from '../core/process-match';
import { MOCK_PROJECT_ID, MOCK_SERVER_IDS, RETRANSFORM_ERROR, classFileNamesOf } from './mock-data';

const javaProcess = (pid: number, jar: string, startedAt: string): ProbeProcess => ({
  pid,
  user: 'app',
  command: `java -Xms512m -Xmx2g -jar ${jar}`,
  startedAt,
});

/** 登录用户手工排查后留下的 arthas-boot 进程：命令行里带着目标类名，用来验证「排除 Arthas 自身进程」 */
const ARTHAS_BOOT_PROCESS: ProbeProcess = {
  pid: 31200,
  user: 'root',
  startedAt: 'Sat Nov 28 10:20:33 2026',
  command:
    'java -jar /app/arthas/arthas-boot.jar --select 31012 --telnet-port 51012 -c retransform -c 18b4aac2 ' +
    '/tmp/hotdeploy/SaleOrderService-202611281020/SaleOrderService.class',
};

/** 各预置服务器的 java 进程（含 Arthas 自身进程，筛选交给 src/core/process-match.ts） */
const PROCESSES: ReadonlyMap<string, readonly ProbeProcess[]> = new Map([
  [
    MOCK_SERVER_IDS.test1,
    [
      javaProcess(31012, '/app/demo/demo-order.jar', 'Sat Nov 28 09:12:10 2026'),
      javaProcess(31055, '/app/demo-2/demo-order.jar', 'Sat Nov 28 09:12:41 2026'),
      javaProcess(22031, '/app/base/demo-base.jar', 'Sat Nov 28 09:13:05 2026'),
      ARTHAS_BOOT_PROCESS,
    ],
  ],
  [
    MOCK_SERVER_IDS.test2,
    [
      javaProcess(8871, '/app/demo/demo-order.jar', 'Sat Nov 28 09:13:02 2026'),
      javaProcess(8902, '/app/demo-2/demo-order.jar', 'Sat Nov 28 09:13:33 2026'),
      javaProcess(8933, '/app/demo-3/demo-order.jar', 'Sat Nov 28 09:14:01 2026'),
      javaProcess(22104, '/app/base/demo-base.jar', 'Sat Nov 28 09:14:20 2026'),
    ],
  ],
  [
    MOCK_SERVER_IDS.prod1,
    [javaProcess(7001, '/app/demo/demo-order.jar', 'Fri Nov 27 21:00:12 2026')],
  ],
  [
    MOCK_SERVER_IDS.prod2,
    [javaProcess(7011, '/app/demo/demo-order.jar', 'Fri Nov 27 21:04:38 2026')],
  ],
]);

/** 未预置的服务器（界面上新增的）使用的通用进程 */
const GENERIC_PROCESSES: readonly ProbeProcess[] = [
  javaProcess(4001, '/app/demo/demo-order.jar', 'Fri Nov 27 22:30:05 2026'),
  javaProcess(4002, '/app/base/demo-base.jar', 'Fri Nov 27 22:30:41 2026'),
];

/** 各服务器上目标进程的 classLoaderHash（同一台服务器上同类进程的类加载器相同） */
const CLASS_LOADER_HASHES: ReadonlyMap<string, string> = new Map([
  [MOCK_SERVER_IDS.test1, '18b4aac2'],
  [MOCK_SERVER_IDS.test2, '18b4aac2'],
  [MOCK_SERVER_IDS.prod1, '3f9c1d2e'],
  [MOCK_SERVER_IDS.prod2, '3f9c1d2e'],
]);
const GENERIC_CLASS_LOADER_HASH = '5e21b7c4';

/**
 * 某台服务器上探测到的 java 进程；未预置的服务器返回通用进程
 * @param serverId - 服务器 id
 * @returns 进程列表（每次返回新数组）
 */
export const processesOf = (serverId: string): ProbeProcess[] => [
  ...(PROCESSES.get(serverId) ?? GENERIC_PROCESSES),
];

/**
 * 某台服务器上目标进程的 classLoaderHash
 * @param serverId - 服务器 id
 * @returns 八位十六进制
 */
export const classLoaderHashOf = (serverId: string): string =>
  CLASS_LOADER_HASHES.get(serverId) ?? GENERIC_CLASS_LOADER_HASH;

/**
 * 按进程号在一台预置服务器的进程表里查找（预置数据内部引用进程用）
 * @param serverId - 服务器 id
 * @param pid - 进程号
 * @returns 找到的进程
 * @throws {Error} 预置数据引用了不存在的进程
 */
const processByPid = (serverId: string, pid: number): ProbeProcess => {
  const found = processesOf(serverId).find((item) => item.pid === pid);
  if (found === undefined) throw new Error(`预置数据错误：服务器 ${serverId} 上没有进程 ${pid}`);
  return found;
};

/**
 * 探测到的环境：java / unzip / jar / boot jar 各服务器一致，Arthas 版本随「推送安装」变化，由调用方传入
 * @param arthasVersions - 登录用户 ~/.arthas/lib 下已安装的版本
 * @returns 环境信息
 */
export const envOf = (arthasVersions: readonly string[]): ServerEnvInfo => ({
  javaVersion: '1.8.0_332',
  arthasVersions: [...arthasVersions],
  bootJarExists: true,
  // boot jar 是 3.7.3：大版本为 3，Arthas 页据此提示「版本要与 boot jar 的大版本一致」
  bootJarMajorVersion: 3,
  hasUnzip: true,
  hasJar: true,
});

/**
 * 各服务器初始已安装的 Arthas 版本：前两台装了 3.7.3，生产服务器未安装
 * 生产部署预置（prod=1）下生产服务器也已装上 3.7.3：否则热更新会在 prepare 之前被
 * 「服务器上没有 Arthas 版本」拦下，生产确认框那条链路就走不到
 * @param prodDeploy - 是否给生产服务器预装 Arthas
 * @returns 服务器 id → 已装版本列表
 */
export const createInstalledVersions = (prodDeploy: boolean): Map<string, string[]> => {
  const versions = new Map<string, string[]>([
    [MOCK_SERVER_IDS.test1, ['3.7.3']],
    [MOCK_SERVER_IDS.test2, ['3.7.3']],
    [MOCK_SERVER_IDS.prod1, prodDeploy ? ['3.7.3'] : []],
    [MOCK_SERVER_IDS.prod2, prodDeploy ? ['3.7.3'] : []],
  ]);
  return versions;
};

// ---- 台账 ----

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;

/** 构造一条台账里的节点结果：进程取自进程表，成功时带该服务器的 classLoaderHash */
const nodeResult = (
  serverId: string,
  serverName: string,
  pid: number,
  status: NodeResult['status'],
  message: string,
): NodeResult => ({
  process: toTargetProcess(serverId, serverName, processByPid(serverId, pid)),
  status,
  classLoaderHash: status === 'ok' ? classLoaderHashOf(serverId) : null,
  message,
});

/**
 * 预置台账：3 条记录，时间相对 now，保证始终是「过去」
 * @param now - 当前时间（毫秒时间戳）
 * @returns 台账记录，新的在前
 */
export const createMockLedger = (now: number): LedgerRecord[] => [
  {
    id: 'ledger-1',
    at: now - 2 * HOUR_MS,
    projectId: MOCK_PROJECT_ID,
    projectName: 'DemoProject',
    moduleDir: 'demo-order',
    classNames: ['com.example.demo.order.service.SaleOrderService'],
    classFiles: classFileNamesOf('SaleOrderService'),
    nodes: [
      nodeResult(MOCK_SERVER_IDS.test1, "192.168.1.101", 31012, 'ok', 'retransform success, size: 3, classes:'),
      nodeResult(MOCK_SERVER_IDS.test1, "192.168.1.101", 31055, 'ok', 'retransform success, size: 3, classes:'),
      nodeResult(MOCK_SERVER_IDS.test2, "192.168.1.102", 8871, 'ok', 'retransform success, size: 3, classes:'),
      nodeResult(MOCK_SERVER_IDS.test2, "192.168.1.102", 8902, 'failed', RETRANSFORM_ERROR),
      nodeResult(MOCK_SERVER_IDS.test2, "192.168.1.102", 8933, 'skipped', ''),
    ],
    durationMs: 38000,
    released: false,
    // 这条记了差异：台账里能展开看「这次改了什么」
    diffs: [
      {
        className: 'com.example.demo.order.service.SaleOrderService',
        serverId: MOCK_SERVER_IDS.test1,
        serverName: '192.168.1.101',
        pid: 31012,
        error: null,
        lines: [
          { change: 'context', lineNumber: 42, text: '    public long calcAmount(Long orderId) {' },
          { change: 'del', lineNumber: 43, text: '        return basePrice;' },
          { change: 'add', lineNumber: 43, text: '        return basePrice * discount;' },
          { change: 'context', lineNumber: 44, text: '    }' },
        ],
      },
    ],
  },
  {
    id: 'ledger-2',
    at: now - 26 * HOUR_MS,
    projectId: MOCK_PROJECT_ID,
    projectName: 'DemoProject',
    moduleDir: 'demo-base',
    classNames: ['com.example.base.menu.service.MenuService'],
    classFiles: classFileNamesOf('MenuService'),
    nodes: [
      nodeResult(MOCK_SERVER_IDS.test1, "192.168.1.101", 22031, 'ok', 'retransform success, size: 2, classes:'),
      nodeResult(MOCK_SERVER_IDS.test2, "192.168.1.102", 22104, 'ok', 'retransform success, size: 2, classes:'),
    ],
    durationMs: 12000,
    released: false,
    diffs: [],
  },
  {
    id: 'ledger-3',
    at: now - 4 * DAY_MS,
    projectId: MOCK_PROJECT_ID,
    projectName: 'DemoProject',
    moduleDir: 'demo-order',
    classNames: ['com.example.demo.order.dao.OrderMapper'],
    classFiles: classFileNamesOf('OrderMapper'),
    nodes: [
      nodeResult(MOCK_SERVER_IDS.test1, "192.168.1.101", 31012, 'ok', 'retransform success, size: 1, classes:'),
      nodeResult(MOCK_SERVER_IDS.test1, "192.168.1.101", 31055, 'ok', 'retransform success, size: 1, classes:'),
      nodeResult(MOCK_SERVER_IDS.test2, "192.168.1.102", 8871, 'ok', 'retransform success, size: 1, classes:'),
      nodeResult(MOCK_SERVER_IDS.test2, "192.168.1.102", 8902, 'ok', 'retransform success, size: 1, classes:'),
    ],
    durationMs: 9000,
    released: true,
    diffs: [],
  },
];
