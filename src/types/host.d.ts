/**
 * @file 宿主环境（ZTools preload）注入对象的类型声明：window.services 与 window.utools 用到的子集
 *
 * 运行时来源：public/preload.js 挂载的 window.services，以及 preload 做了别名适配的 window.utools
 * （ZTools 下即全局 ztools）。渲染层不直接使用这些声明，统一经 src/services/hot-client.ts 调用。
 *
 * 本文件是渲染层与 preload 之间的接口契约（实施约定 §3），并行开发期间冻结；需要时只做追加式的小改动。
 * window.utools 的声明在同目录的 utools.d.ts 里（那边也转出去，既有 import 不受影响）。
 */
import type { ServerConfig } from './config';
import type { ProbeResult } from './probe';
import type {
  PrepareRequest,
  PrepareResult,
  TargetProcess,
  ExecuteResult,
  ArthasMirror,
} from './run';
import type { HostApi } from './utools';

// ===== utools 相关类型：从 utools.d.ts 转出去，既有 import { HostApi } from '../types/host' 的写法照样能用 =====
export type { HostApi };
export type { OpenDialogProperty, DialogFilter, OpenDialogOptions, LaunchParam, ShellOpenResult } from './utools';

// ===== Arthas 页 =====
// ArthasMirror 定义在 run.ts（下载事件要用），这里转出去，既有 import { ArthasMirror } from '../types/host' 的写法照样能用
export type { ArthasMirror };
export interface LocalPackage {
  version: string;
  path: string;
  size: number;
  /** 下载完成时间（毫秒时间戳）：界面显示「12-02」这样的日期用；未知时为 null */
  downloadedAt: number | null;
}
export interface PushResult { serverId: string; ok: boolean; skipped: boolean; error: string | null }

// ===== window.services（preload 暴露）=====
export interface HostServices {
  readClipboard(): string;
  /** 文件是否存在（粘贴路径、恢复上次选择的文件时校验） */
  fileExists(path: string): Promise<boolean>;
  /** 读一个文本文件的内容（UTF-8）；读不到时为 null */
  readTextFile(path: string): Promise<string | null>;
  /** 只读探测：进程列表 + java / arthas / boot jar / unzip */
  probe(server: ServerConfig): Promise<ProbeResult>;
  testConnection(server: ServerConfig): Promise<{ ok: boolean }>;
  /** 列出工程根目录下含 src/main/java 的子目录（相对路径，最深两层） */
  scanModules(rootPath: string): Promise<{ moduleDirs: string[] }>;
  /** 编译 → 上传 →（有生产节点时）取差异 */
  prepare(req: PrepareRequest): Promise<PrepareResult>;
  /** 按节点串行 retransform，失败即停 */
  execute(buildId: string, targets: TargetProcess[]): Promise<ExecuteResult>;
  /** 中止：编译中则结束 mvn；节点循环中则当前节点做完即停 */
  cancelRun(buildId: string): void;
  /** 放弃一个批次：只取差异、不执行热更新时清掉批次登记 */
  discardRun(buildId: string): void;
  listArthasVersions(proxy: string | null): Promise<{ ok: boolean; versions: string[]; error: string | null }>;
  downloadArthas(version: string, mirror: ArthasMirror, proxy: string | null): Promise<{ ok: boolean; path: string; error: string | null }>;
  listLocalPackages(): Promise<LocalPackage[]>;
  pushArthas(version: string, servers: ServerConfig[]): Promise<PushResult[]>;
  /** 用系统文件管理器打开插件数据目录 */
  openDataDir(): void;
}

declare global {
  interface Window {
    /** preload 暴露的能力白名单（public/preload.js） */
    services?: HostServices;
  }
}

export {};
