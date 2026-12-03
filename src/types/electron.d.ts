/**
 * @file 宿主提供的 electron 模块的类型声明（仅开发期类型检查用，不产出任何运行时代码）
 *
 * 插件在 ZTools / uTools 宿主里跑，宿主提供了 electron 的剪贴板与 shell 能力；
 * 但本机 node_modules 里没有 electron 及其类型，preload 侧 require('electron') 会被类型检查判为
 * 「找不到模块」。这里补一个最小声明，只覆盖插件实际用到的那两个能力。
 */
declare module 'electron' {
  /** 剪贴板：读的是纯文本 */
  export const clipboard: {
    readText(): string;
    writeText(text: string): void;
  };
  /** 系统外壳：openPath 的约定是成功时 resolve 空串，失败时 resolve 错误信息 */
  export const shell: {
    openPath(fullPath: string): Promise<string>;
  };
}
