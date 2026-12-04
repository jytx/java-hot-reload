/**
 * @file 开发环境的假宿主入口：在 window 上安装假的 services 与 utools（仅开发环境，不进入生产构建）
 *
 * 由 src/main.ts 在开发环境且 window.services 不存在时动态加载（实施约定 §6）。目标是让各页签不依赖 ZTools
 * 就能开发与走查，所以 window.services 的全部能力与 window.utools 用到的子集都要装上，行为尽量贴近真实宿主：
 * - services：探测 / 测试连接 / 扫描模块在本地模拟；prepare / execute / cancelRun 见 mock-pipeline.ts；
 *   Arthas 下载与推送安装见 mock-arthas.ts；
 * - utools：dbStorage 用内存 Map 并预置数据（mock-data.ts）；文件 / 目录选择框按 URL 参数返回预置路径；
 *   setExpendHeight、shellOpenPath、shellShowItemInFolder 为空操作；copyText、showNotification 打印到控制台；
 *   getPathForFile 返回预置路径。
 * 另外，URL 带 tab 参数时在应用挂载前切到指定页签（界面走查工具 open 步骤的约定，参数说明见 mock-config.ts）。
 * utools 的类型在契约 HostApi 之上多了 shellShowItemInFolder：实施约定 §6 要求模拟它，但契约声明里没有这一项。
 */
import { useNav } from '../composables/useNav';
import type { ServerConfig } from '../types/config';
import type { ProbeResult } from '../types/probe';
import type { HostApi, HostServices, OpenDialogOptions, ShellOpenResult } from '../types/host';
import { STORAGE_KEYS } from '../core/storage';
import { createMockArthas } from './mock-arthas';
import { parseMockOptions, sleep, stepDelayOf, type MockOptions } from './mock-config';
import { MOCK_MODULE_DIRS, MOCK_PROJECT_ROOT, createMockProjects, createMockServers } from './mock-data';
import { createMockPipeline } from './mock-pipeline';
import { createInstalledVersions, createMockLedger, envOf, processesOf } from './mock-processes';

/** 控制台输出的前缀：一眼区分假宿主的输出与页面自身的日志 */
const LOG_TAG = '[mock-host]';

/** 假宿主的 utools：契约 HostApi 之上补 shellShowItemInFolder */
export interface MockHostApi extends HostApi {
  shellShowItemInFolder(fullPath: string): void;
}

/** 安装结果：装到 window 上的两个对象，以及 dbStorage 的底层 Map（测试与调试可直接检查落库内容） */
export interface MockHost {
  readonly services: HostServices;
  readonly utools: MockHostApi;
  readonly storage: Map<string, unknown>;
}

/** 路径是否是预置工程某个模块下的 .java 源文件：<工程根>/<模块>/src/main/java/…/X.java */
const isProjectJavaFile = (path: string): boolean =>
  path.endsWith('.java') &&
  MOCK_MODULE_DIRS.some((dir) => path.startsWith(`${MOCK_PROJECT_ROOT}/${dir}/src/main/java/`));

/** 假宿主认为「存在」的文件：对话框选中的路径、剪贴板里的路径，以及预置工程里的源文件 */
const createKnownFiles = (options: MockOptions): ReadonlySet<string> =>
  new Set([...options.pickFiles, options.clipboard.trim()].filter((path) => path !== ''));

/**
 * 按路径造一段 .java 源码：package 与类名跟路径推导的一致
 * （文件真的在磁盘上时读真实内容，读不到才用这一段顶上）
 * @param path - .java 文件路径
 * @returns 源码文本
 */
const mockSourceOf = (path: string): string => {
  const marker = '/src/main/java/';
  const index = path.indexOf(marker);
  const rest = index < 0 ? path : path.slice(index + marker.length);
  const segments = rest.split('/');
  const fileName = segments.pop() ?? 'Unknown.java';
  const packageName = segments.join('.');
  const className = fileName.replace(/\.java$/, '');
  const packageLine = packageName === '' ? '' : `package ${packageName};\n\n`;
  return `${packageLine}public class ${className} {\n}\n`;
};

/** 按对话框的选择方式返回预置路径；没有预置路径视为用户取消 */
const pickFor = (dialog: OpenDialogOptions, options: MockOptions): string[] | undefined => {
  const isDirectory = dialog.properties.includes('openDirectory');
  const picked = isDirectory ? options.pickDirs : options.pickFiles;
  const result = picked.length > 0 ? [...picked] : undefined;
  console.info(`${LOG_TAG} showOpenDialog（${isDirectory ? '选目录' : '选文件'}）→ ${result?.join('、') ?? '用户取消'}`);
  return result;
};

/**
 * 创建假宿主的 utools
 * @param options - 运行选项
 * @param storage - dbStorage 的底层 Map
 * @returns 装到 window.utools 上的对象
 */
const createMockHostApi = (options: MockOptions, storage: Map<string, unknown>): MockHostApi => {
  /** 已经被「拖进来」过几个文件：一次拖多个时，它们依次对应 pick 参数里的各个路径 */
  let droppedCount = 0;
  return {
    dbStorage: {
      getItem: (key: string): unknown => storage.get(key) ?? null,
      setItem: (key: string, value: unknown): void => {
        storage.set(key, value);
      },
      removeItem: (key: string): void => {
        storage.delete(key);
      },
    },
    setExpendHeight: (height: number): void => {
      console.info(`${LOG_TAG} setExpendHeight(${height})`);
    },
    showNotification: (body: string): void => {
      console.info(`${LOG_TAG} 系统通知：${body}`);
    },
    copyText: (text: string): boolean => {
      console.info(`${LOG_TAG} 复制到剪贴板：${text}`);
      return true;
    },
    showOpenDialog: (dialog: OpenDialogOptions): string[] | undefined => pickFor(dialog, options),
    // 拖进来的文件依次取 pick 参数里的路径：第 1 个文件是 pick 的第 1 个值，以此类推；拖得比预置的多时取不到路径
    getPathForFile: (): string => options.pickFiles[droppedCount++] ?? '',
    shellOpenPath: (_fullPath: string): ShellOpenResult => ({ success: true }),
    shellShowItemInFolder: (_fullPath: string): void => {},
  };
};

/** 探测失败（fail=probe）时的报错文案 */
const PROBE_ERROR = '探测失败：连接 192.168.1.101:22 超时（30000 毫秒）';

/** 测试连接失败（fail=connect）时的报错文案 */
const CONNECT_ERROR = '无法连接：所有地址都连接失败（192.168.1.101:22）';

/**
 * 创建假宿主的 services
 * @param options - 运行选项
 * @param installed - 各服务器已安装的 Arthas 版本（探测与推送安装共享）
 * @returns 装到 window.services 上的对象
 */
const createMockServices = (options: MockOptions, installed: Map<string, string[]>): HostServices => {
  const stepDelay = stepDelayOf(options);
  const knownFiles = createKnownFiles(options);
  const pipeline = createMockPipeline(options);
  const arthas = createMockArthas(options, installed);

  /** 测试连接：主机地址为空时失败，与真实宿主连不上空地址一致 */
  const testConnection = async (server: ServerConfig): Promise<{ ok: boolean }> => {
    await sleep(stepDelay);
    if (options.failure === 'connect') throw new Error(CONNECT_ERROR);
    if (server.host.trim() === '') throw new Error('无法连接：主机地址为空');
    return { ok: true };
  };

  /** 扫描模块：只有预置工程的根目录是「存在的目录」 */
  const scanModules = async (rootPath: string): Promise<{ moduleDirs: string[] }> => {
    await sleep(stepDelay);
    if (rootPath.replace(/\/+$/, '') !== MOCK_PROJECT_ROOT) {
      throw new Error(`工程根目录不存在或不是目录：${rootPath}`);
    }
    return { moduleDirs: [...MOCK_MODULE_DIRS] };
  };

  /**
   * 读一个文件的内容：按路径造一段（package 与类名跟路径推导的一致）。
   * 假宿主跑在浏览器里，读不了真实文件；刷新之后类全名不变，走查能看清前后差别。
   */
  const readTextFile = async (path: string): Promise<string | null> => {
    if (!(knownFiles.has(path) || isProjectJavaFile(path))) return null;
    await sleep(stepDelay);
    return mockSourceOf(path);
  };

  return {
    readClipboard: (): string => options.clipboard,
    fileExists: (path: string): Promise<boolean> => Promise.resolve(knownFiles.has(path) || isProjectJavaFile(path)),
    readTextFile,
    probe: async (server: ServerConfig): Promise<ProbeResult> => {
      await sleep(stepDelay);
      // fail=probe：探测失败，界面据此显示「连接失败」并给出重试入口
      if (options.failure === 'probe') return { ok: false, error: PROBE_ERROR };
      return { ok: true, processes: processesOf(server.id), env: envOf(installed.get(server.id) ?? []) };
    },
    testConnection,
    scanModules,
    prepare: pipeline.prepare,
    execute: pipeline.execute,
    cancelRun: pipeline.cancelRun,
    // 只取差异不执行的那一轮会清掉批次登记；假宿主没有真实的批次表，做个空操作即可
    discardRun: (): void => {},
    listArthasVersions: arthas.listArthasVersions,
    downloadArthas: arthas.downloadArthas,
    listLocalPackages: arthas.listLocalPackages,
    pushArthas: arthas.pushArthas,
    openDataDir: (): void => {
      console.info(`${LOG_TAG} 打开数据目录（浏览器里无操作）`);
    },
  };
};

/**
 * 安装假宿主：在 window 上装上 services 与 utools，dbStorage 里写入预置数据
 * @param options - 运行选项
 * @returns 安装结果
 */
export const installMockHost = (options: MockOptions): MockHost => {
  const installed = createInstalledVersions(options.prodDeploy);
  // empty=1：预置数据为空，走查「还没有服务器 / 没有项目」时的引导
  const servers = options.empty ? [] : createMockServers();
  const projects = options.empty ? [] : createMockProjects(options.prodDeploy);
  const storage = new Map<string, unknown>([
    [STORAGE_KEYS.servers, JSON.stringify(servers)],
    [STORAGE_KEYS.projects, JSON.stringify(projects)],
    [STORAGE_KEYS.ledger, JSON.stringify(options.empty ? [] : createMockLedger(Date.now()))],
    [STORAGE_KEYS.last, JSON.stringify([])],
  ]);
  const services = createMockServices(options, installed);
  const utools = createMockHostApi(options, storage);
  window.services = services;
  window.utools = utools;
  console.info(`${LOG_TAG} 已安装（scenario=${options.scenario}）`);
  return { services, utools, storage };
};

/**
 * 从当前页面的 URL 读取参数并安装假宿主，供 src/main.ts 调用；带 tab 参数时同时切到指定页签
 * @returns 安装结果；已在真实宿主里（window.services 已存在）时不安装，返回 null
 */
export const installMockHostFromUrl = (): MockHost | null => {
  if (typeof window.services !== 'undefined') return null;
  const { options, errors } = parseMockOptions(window.location.search);
  // 参数写错时报错误（界面走查工具把控制台错误判为失败），同时按默认场景照常安装，页面仍可打开
  for (const error of errors) console.error(`${LOG_TAG} ${error}`);
  const host = installMockHost(options);
  // 必须赶在应用挂载之前切好页签：首次渲染就是目标页签，走查脚本的 open 之后不必再点一次
  if (options.tab !== '') useNav().goTo(options.tab, {});
  return host;
};
