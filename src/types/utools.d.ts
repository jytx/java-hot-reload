/**
 * @file 宿主平台 API（ZTools / uTools）的类型声明：window.utools 用到的子集
 *
 * 运行时来源：public/preload.js 把 ZTools 的全局对象 ztools 挂成 utools 别名
 * （uTools 环境下本来就是 utools）。渲染层统一用 window.utools，不直接用 window.ztools。
 *
 * 签名取自 ZTools 官方文档「插件 API」一页：showOpenDialog 的选项与 Electron 的 showOpenDialogSync
 * 一致、返回 string[] | undefined；dbStorage 的值会自动序列化为 JSON，不存在时 getItem 返回 null。
 * 除 dbStorage 外都是可选的：浏览器里直接打开开发页面时没有宿主。
 */

/** 文件选择框可用的选择方式（只声明插件用到的三种） */
export type OpenDialogProperty = 'openFile' | 'openDirectory' | 'multiSelections';

/** 文件选择框的类型过滤，与 Electron OpenDialogOptions.filters 同形 */
export interface DialogFilter {
  name: string;
  extensions: string[];
}

/** 文件选择框配置：只声明插件用到的字段，形态与 Electron 的 OpenDialogOptions 一致 */
export interface OpenDialogOptions {
  title?: string;
  defaultPath?: string;
  properties: readonly OpenDialogProperty[];
  filters?: DialogFilter[];
}

/** 插件进入事件的启动参数（官方文档的 LaunchParam） */
export interface LaunchParam {
  payload: unknown;
  type: 'text' | 'regex' | 'over';
  code: string;
}

/** shellOpenPath 的返回：成功时 success 为 true，失败时带 error */
export interface ShellOpenResult {
  success: boolean;
  error?: string;
}

/** ZTools / uTools 平台 API，只声明插件用到的子集 */
export interface HostApi {
  /** 键值对持久化，按插件名称隔离；值自动序列化为 JSON，不存在时 getItem 返回 null */
  dbStorage: {
    getItem(key: string): unknown;
    setItem(key: string, value: unknown): void;
    removeItem(key: string): void;
  };
  /** 插件进入回调（含触发指令 code） */
  onPluginEnter?: (callback: (payload: LaunchParam) => void) => void;
  /** 调整插件窗口高度 */
  setExpendHeight?: (height: number) => void;
  /** 系统通知 */
  showNotification?: (body: string) => void;
  /** 复制文本到剪贴板 */
  copyText?: (text: string) => boolean;
  /** 文件 / 目录选择框；用户取消时返回 undefined */
  showOpenDialog?: (options: OpenDialogOptions) => string[] | undefined;
  /** 拖放文件的真实路径 */
  getPathForFile?: (file: File) => string;
  /** 用系统默认方式打开文件或文件夹 */
  shellOpenPath?: (fullPath: string) => ShellOpenResult;
}

declare global {
  interface Window {
    /** ZTools 的原生全局对象。preload 据此挂 utools 别名，渲染层统一使用 utools，不直接用它 */
    ztools?: HostApi;
    /** ZTools/uTools 平台 API（preload 已做别名适配，此处仅声明插件用到的子集） */
    utools?: HostApi;
  }
}

export {};
