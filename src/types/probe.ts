/**
 * @file 远端环境探测结果的强类型定义（preload 的 probe 返回，渲染层只读）
 * 类型声明是接口契约（实施约定 §3），并行开发期间冻结；需要时只做追加式的小改动。
 */

export interface ProbeProcess {
  pid: number;
  user: string;
  command: string;              // 完整命令行
  startedAt: string;            // ps 的 lstart 原文
}

/** 远端环境探测 */
export interface ServerEnvInfo {
  javaVersion: string | null;   // 如 1.8.0_332；取不到为 null
  arthasVersions: string[];     // 登录用户 ~/.arthas/lib 下的版本目录名
  bootJarExists: boolean;
  /** boot jar 的 Arthas 大版本（3 或 4）：3.x 的 boot 只认 3.x 的库，Arthas 页据此提示版本匹配。
   *  取不到（boot jar 不存在或读不出版本号）为 null */
  bootJarMajorVersion: number | null;
  hasUnzip: boolean;
  hasJar: boolean;              // 是否有 jar 命令（解压回退）
}

export type ProbeResult =
  | { ok: true; processes: ProbeProcess[]; env: ServerEnvInfo }
  | { ok: false; error: string };
