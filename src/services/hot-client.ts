/**
 * @file 渲染进程侧的 preload 能力封装：window.services 的类型化调用 + 进度事件订阅 + utools 直通
 *
 * 组件层只与本模块交互，不直接触碰 window.services 与 CustomEvent 细节。
 * 本文件是接口契约的一部分（实施约定 §3），并行开发期间冻结；需要时只做追加式的小改动。
 */
import type { ServerConfig } from '../types/config';
import type { ProbeResult } from '../types/probe';
import type {
  PrepareRequest,
  PrepareResult,
  TargetProcess,
  ExecuteResult,
  RunLogEvent,
  RunNodeEvent,
  DownloadEvent,
} from '../types/run';
import type {
  ArthasMirror,
  LocalPackage,
  PushResult,
  DialogFilter,
  HostServices,
  LaunchParam,
  ShellOpenResult,
} from '../types/host';

/** 进度事件名（与 public/host/event-bridge.js 的 EVENTS 一致） */
const EVENTS = {
  log: 'hr:log',
  node: 'hr:node',
  download: 'hr:download',
} as const;

/** preload 是否可用（浏览器直接打开开发页面且没有安装假宿主时为 false，用于给出友好提示） */
export const isHostAvailable = (): boolean => typeof window.services !== 'undefined';

/** 调用 preload 的异步能力；宿主不可用时以 reject 报错，错误文案只写在这一处 */
const callService = <T>(invoke: (services: HostServices) => Promise<T>): Promise<T> => {
  if (!window.services) return Promise.reject(new Error('宿主环境不可用'));
  return invoke(window.services);
};

// ---- window.services：各能力的类型化封装（返回值类型直接取自契约，契约变了这里跟着变）----

/** 读取系统剪贴板纯文本；宿主不可用时返回空串 */
export const readClipboard = (): string => window.services?.readClipboard() ?? '';

/** 文件是否存在 */
export const fileExists = (path: string): Promise<boolean> => callService((services) => services.fileExists(path));

/**
 * 读一个文本文件的内容（UTF-8）。读不到（不存在、没权限）时为 null
 * @param path - 文件路径
 * @returns 文件内容；读不到时为 null
 */
export const readTextFile = (path: string): Promise<string | null> =>
  callService((services) => services.readTextFile(path));

/**
 * 直接调宿主的探测能力（底层直通，不走缓存）。
 *
 * 各页面不要直接用它：探测是连服务器的动作，同一台服务器会被热更新页、项目页、Arthas 页反复探测。
 * 请用 src/composables/useProbe.ts 的缓存版本：
 * - 普通的探测用 useProbe().probe(server)（60 秒内同一份配置不重复探测）；
 * - 界面上的「重新探测」按钮、项目页的「测试匹配」用 useProbe().reprobe(server)（强制重新连一次）。
 * 本函数保留给 useProbe 内部使用，以及确实需要绕过缓存的场合。
 */
export const probe = (server: ServerConfig): Promise<ProbeResult> =>
  callService((services) => services.probe(server));

/** 测试连接：仅验证凭据与可达性 */
export const testConnection = (server: ServerConfig): Promise<{ ok: boolean }> =>
  callService((services) => services.testConnection(server));

/** 列出工程根目录下含 src/main/java 的子目录 */
export const scanModules = (rootPath: string): Promise<{ moduleDirs: string[] }> =>
  callService((services) => services.scanModules(rootPath));

/** 编译 → 上传 →（有生产节点时）取差异 */
export const prepare = (req: PrepareRequest): Promise<PrepareResult> =>
  callService((services) => services.prepare(req));

/** 按节点串行 retransform，失败即停 */
export const execute = (buildId: string, targets: TargetProcess[]): Promise<ExecuteResult> =>
  callService((services) => services.execute(buildId, targets));

/** 中止本次执行。同步且无返回值：宿主不可用时无事发生 */
export const cancelRun = (buildId: string): void => {
  window.services?.cancelRun(buildId);
};

/**
 * 放弃一个批次：只取差异、不执行热更新的那一轮用它清掉宿主那边的批次登记。
 * 同步且无返回值：宿主不可用时无事发生
 * @param buildId - 批次号
 */
export const discardRun = (buildId: string): void => {
  window.services?.discardRun(buildId);
};

/** 查询官方版本列表 */
export const listArthasVersions = (proxy: string | null): ReturnType<HostServices['listArthasVersions']> =>
  callService((services) => services.listArthasVersions(proxy));

/** 下载指定版本的完整包到插件数据目录 */
export const downloadArthas = (
  version: string,
  mirror: ArthasMirror,
  proxy: string | null,
): ReturnType<HostServices['downloadArthas']> =>
  callService((services) => services.downloadArthas(version, mirror, proxy));

/** 列出本地包库里已下载的完整包 */
export const listLocalPackages = (): Promise<LocalPackage[]> =>
  callService((services) => services.listLocalPackages());

/** 把完整包推送并安装到所选服务器 */
export const pushArthas = (version: string, servers: ServerConfig[]): Promise<PushResult[]> =>
  callService((services) => services.pushArthas(version, servers));

/** 用系统文件管理器打开插件数据目录。同步且无返回值：宿主不可用时无事发生 */
export const openDataDir = (): void => {
  window.services?.openDataDir();
};

// ---- 进度事件订阅：preload 经 document 上的 CustomEvent 推送 ----

/** 监听 document 上指定名称的 CustomEvent，把 detail 交给回调
 * @returns 取消订阅函数 */
const subscribe = <T>(eventName: string, handler: (detail: T) => void): (() => void) => {
  const listener = (event: Event): void => handler((event as CustomEvent<T>).detail);
  document.addEventListener(eventName, listener);
  return () => document.removeEventListener(eventName, listener);
};

/** 订阅执行日志（事件名 hr:log）
 * @param handler - 收到一条日志时的回调
 * @returns 取消订阅函数 */
export const onRunLog = (handler: (event: RunLogEvent) => void): (() => void) =>
  subscribe<RunLogEvent>(EVENTS.log, handler);

/** 订阅节点状态变化（事件名 hr:node，每个节点开始与结束时各一次）
 * @param handler - 收到一次节点状态时的回调
 * @returns 取消订阅函数 */
export const onRunNode = (handler: (event: RunNodeEvent) => void): (() => void) =>
  subscribe<RunNodeEvent>(EVENTS.node, handler);

/** 订阅下载进度（事件名 hr:download）
 * @param handler - 收到一次进度时的回调
 * @returns 取消订阅函数 */
export const onDownloadProgress = (handler: (event: DownloadEvent) => void): (() => void) =>
  subscribe<DownloadEvent>(EVENTS.download, handler);

// ---- utools 直通：宿主 API 的最小封装，宿主不可用时返回安全的空值 ----

/** 弹出文件选择框（可多选：一次热更可以选同一个模块的多个文件）
 * @param title - 选择框标题
 * @param defaultPath - 打开时的初始目录，空串表示不指定
 * @param filters - 文件类型过滤
 * @returns 选中的文件路径；用户取消或宿主不可用时为空数组 */
export const pickFiles = (title: string, defaultPath: string, filters: readonly DialogFilter[]): string[] =>
  window.utools?.showOpenDialog?.({ title, defaultPath, properties: ['openFile', 'multiSelections'], filters: [...filters] }) ?? [];

/** 弹出目录选择框
 * @param title - 选择框标题
 * @param defaultPath - 打开时的初始目录，空串表示不指定
 * @returns 选中的目录路径；用户取消或宿主不可用时为空数组 */
export const pickDirectory = (title: string, defaultPath: string): string[] =>
  window.utools?.showOpenDialog?.({ title, defaultPath, properties: ['openDirectory'] }) ?? [];

/** 取拖放文件的真实路径；宿主不可用时返回空串 */
export const getPathForFile = (file: File): string => window.utools?.getPathForFile?.(file) ?? '';

/** 调整插件窗口高度 */
export const setExpendHeight = (height: number): void => {
  window.utools?.setExpendHeight?.(height);
};

/**
 * 订阅插件进入事件：插件已挂载时再次进入会再触发一次，渲染层据此重读剪贴板、补齐上次选择的文件。
 * 宿主不可用时返回空串表示「不监听」，调用方无需判断宿主是否存在
 * @param handler - 进入时的回调，参数是启动参数（payload / type / code）
 * @returns 取消订阅函数（宿主不支持时为空操作）
 */
export const onPluginEnter = (handler: (payload: LaunchParam) => void): (() => void) => {
  const host = window.utools;
  if (!host?.onPluginEnter) return () => undefined;
  host.onPluginEnter((payload) => handler(payload));
  // utools 的 onPluginEnter 没有返回取消函数：宿主不提供退订方式，这里只能返回空操作
  return () => undefined;
};

/** 发系统通知 */
export const notify = (body: string): void => {
  window.utools?.showNotification?.(body);
};

/** 复制文本到剪贴板 */
export const copyText = (text: string): void => {
  window.utools?.copyText?.(text);
};

/** 用系统默认方式打开文件或目录 */
export const openPath = (path: string): ShellOpenResult =>
  window.utools?.shellOpenPath?.(path) ?? { success: false, error: '宿主环境不可用' };
