/**
 * @file 一次热更新的执行数据强类型定义：节点、执行请求与结果、进度事件
 * 类型声明是接口契约（实施约定 §3），并行开发期间冻结；需要时只做追加式的小改动。
 */
import type { ServerConfig, ProjectConfig, ModuleBinding } from './config';

/** Arthas 完整包的下载镜像（阿里云 → Maven Central → GitHub Releases，依次尝试） */
export type ArthasMirror = 'aliyun' | 'center' | 'github';

/** 下载 / 推送安装的阶段：本机下载，或推送到某台服务器 */
export type DownloadStage = 'download' | 'push';

export type RunStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped';

export interface TargetProcess {
  serverId: string;
  /** 服务器名称：台账只存 serverId，服务器被删除后仍要显示得出是哪台机器（与 projectName 冗余存储同理） */
  serverName: string;
  pid: number;
  user: string;
  command: string;
  startedAt: string;
  telnetPort: number;           // 节点专属端口，由渲染层按 20000 + pid % 45000 推导（模数 45000 保证不越过 65535）
}

export interface NodeResult {
  process: TargetProcess;
  status: RunStatus;
  classLoaderHash: string | null;
  message: string;              // 失败原因，或 Arthas 输出的最后一行
}

export interface ClassFileInfo {
  /** 这个 class 属于哪个类：一次热更多个文件时，一批产物来自多个类 */
  className: string;
  name: string;                 // X.class / X$1.class
  path: string;                 // 本地绝对路径
  size: number;
}

export interface PrepareRequest {
  /** 批次号：由渲染层在调用 prepare 之前生成并传入。渲染层据此订阅日志、归属节点结果、随时中止 */
  buildId: string;
  /**
   * 目标 JVM 的主版本号（如 8）：渲染层从探测结果里的 javaVersion 解析出来传进来，
   * 由链路组在 prepare 内与 class 主版本号比对——高版本 class 推给 Java 8 节点会失败，
   * 必须在上传与替换之前拦住。两边用同一个值，不要各算一套。
   * 渲染层拿不到（没探测过）时传 null，链路组就跳过这道校验。
   */
  targetJavaMajorVersion: number | null;
  project: ProjectConfig;
  module: ModuleBinding;
  /** 要热更新的 .java 绝对路径；全部在 module 这个模块里（一次只能热更一个模块的文件） */
  javaFiles: string[];
  /** 类全名，与 javaFiles 一一对应 */
  classNames: string[];
  servers: ServerConfig[];      // 目标节点所在的服务器（去重）
  previewNodes: TargetProcess[];// 需要取差异的节点；测试环境为空数组
}

/** 生产环境确认框用的差异源：服务器当前运行版本 vs 本地新编译版本，均为反编译源码 */
export interface DiffSource {
  /** 取的是哪个类的差异：一次热更多个文件时，同一台服务器每个类各有一条 */
  className: string;
  serverId: string;
  serverName: string;
  pid: number;
  ok: boolean;
  error: string | null;
  oldSource: string;
  newSource: string;
}

export interface PrepareResult {
  buildId: string;              // 执行阶段凭它续跑
  classFiles: ClassFileInfo[];  // 全部类的产物（每个带所属的类）
  /** 全部产物里最高的 class 主版本号：一次编译出来的，各个类本来相同 */
  majorVersion: number;
  remoteDirs: Record<string, string>;                       // serverId → 远端目录
  failedServers: { serverId: string; error: string }[];     // 上传失败的服务器
  diffs: DiffSource[];
}

export interface ExecuteResult {
  nodes: NodeResult[];
  cancelled: boolean;
}

// ===== 事件（CustomEvent 的 detail）=====

export interface LogLine {
  time: number;
  /** 级别：warn 用于「不阻断执行但需要提醒」的提示（如多个 classLoaderHash 取第一个） */
  level: 'info' | 'ok' | 'warn' | 'error';
  text: string;
}
/** 事件名 hr:log */
export interface RunLogEvent { buildId: string; line: LogLine }
/** 事件名 hr:node */
export interface RunNodeEvent { buildId: string; node: NodeResult }
/** 事件名 hr:download：既用于本机下载，也用于推送到服务器 */
export interface DownloadEvent {
  version: string;
  received: number;
  total: number;
  done: boolean;
  error: string | null;
  /** 阶段：本机下载 download，或推送到服务器 push */
  stage: DownloadStage;
  /** 推送时的目标服务器；本机下载时为 null */
  serverId: string | null;
  /** 推送时的目标服务器名称（界面显示「-> 192.168.1.103」用）；本机下载时为 null */
  serverName: string | null;
  /** 本次使用的镜像：下载时是所选镜像；推送时为 null（推送不涉及镜像） */
  mirror: ArthasMirror | null;
}
