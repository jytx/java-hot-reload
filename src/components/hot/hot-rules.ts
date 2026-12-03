/**
 * @file 热更新页的类型定义与纯规则：状态形状、拦截条件、结果汇总
 *
 * 这里全是「不改入参、不碰全局状态」的纯函数与类型，与热更新页绑定，所以放在页签目录下
 * （实施约定 §4：页签专属的格式化函数放各自的 src/components/<页签>/ 下）。
 * 文案格式化在同目录的 hot-format.ts；状态机在 src/composables/useHotRun*.ts。
 */
import type { Ref } from 'vue';
import type { ProjectConfig, ServerConfig } from '../../types/config';
import type {
  ClassFileInfo,
  DiffSource,
  LogLine,
  NodeResult,
  RunStatus,
  TargetProcess,
} from '../../types/run';
import type { ProbeProcess, ServerEnvInfo } from '../../types/probe';
import type { IdentifiedTarget } from '../../core/java-path';
import { ownerBlockReason } from '../../core/process-match';
import { effectiveUserOf } from '../../core/server-identity';
import { javaMajorOfJdkHome, parseJavaMajorVersion } from '../../core/java-version';

/** 热更新页的阶段 */
export type HotPhase =
  | 'idle'
  | 'probing'
  | 'ready'
  | 'preparing'
  | 'confirming'
  | 'executing'
  | 'finished';

/**
 * 这个阶段里能不能换文件、重新探测、改勾选
 * 探测、编译、确认、替换进行中都不行：中途换掉目标，新旧两个批次的日志与节点结果会互相覆盖。
 * @param phase - 当前阶段
 * @returns 锁定时为 true
 */
export const isLockedPhase = (phase: HotPhase): boolean =>
  phase === 'probing' || phase === 'preparing' || phase === 'confirming' || phase === 'executing';

/** 单台服务器的探测结果 */
export interface ServerProbe {
  readonly serverId: string;
  readonly status: 'pending' | 'ok' | 'error';
  /** 探测失败时的原因 */
  readonly error: string | null;
  /** 探测到的远端环境 */
  readonly env: ServerEnvInfo | null;
  /** 探测到的全部 java 进程（没匹配到目标进程时，界面用它列出该机的 java 进程） */
  readonly processes: readonly ProbeProcess[];
}

/** 一个目标节点：勾选状态与执行结果都在这里 */
export interface HotNode {
  target: TargetProcess;
  selected: boolean;
  status: RunStatus;
  classLoaderHash: string | null;
  message: string;
}

/** 流水线阶段的状态 */
export type StageState = 'idle' | 'active' | 'done' | 'fail';

/** 「编译 — 上传 — 解析 Hash — 热替换」四个阶段的状态 */
export interface PipelineStages {
  readonly compile: StageState;
  readonly upload: StageState;
  readonly hash: StageState;
  readonly replace: StageState;
}

/** 一次执行的结果（结构化数据，文案由 hot-format.ts 生成） */
export interface RunResult {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly skipped: number;
  readonly cancelled: boolean;
  /** 第一个失败的节点 */
  readonly failure: { readonly serverName: string; readonly pid: number; readonly reason: string } | null;
  /** 整条链路异常时的原因；正常结束时为 null */
  readonly error: string | null;
}

/** 生产环境确认框的只读快照：确认展示与实际执行共用同一份目标 */
export interface RunConfirmation {
  readonly targets: readonly TargetProcess[];
  readonly servers: readonly ServerConfig[];
  readonly className: string;
  readonly classCount: number;
  readonly startedAt: number;
}

/** 从文件路径识别出来的目标：项目、模块、类（识别规则在 core/java-path.ts 的 identifyTarget） */
export type HotTarget = IdentifiedTarget;

/** 热更新页的全部响应式状态：流程模块都通过它读写 */
export interface HotState {
  readonly filePath: Ref<string>;
  readonly fileError: Ref<string>;
  readonly moduleNotice: Ref<string>;
  readonly target: Ref<HotTarget>;
  readonly probes: Ref<ServerProbe[]>;
  readonly nodes: Ref<HotNode[]>;
  readonly phase: Ref<HotPhase>;
  readonly logs: Ref<LogLine[]>;
  readonly classFiles: Ref<ClassFileInfo[]>;
  readonly majorVersion: Ref<number | null>;
  readonly diffs: Ref<DiffSource[]>;
  readonly confirmVisible: Ref<boolean>;
  /** 本次执行的只读快照；确认框展示与实际执行都以它为准 */
  readonly confirmation: Ref<RunConfirmation | null>;
  readonly result: Ref<RunResult | null>;
  readonly stages: Ref<PipelineStages>;
  /** 上一次执行的节点结果（重试未完成节点时用） */
  readonly lastRunNodes: Ref<readonly NodeResult[]>;
  /** 上一次执行的结果有没有真的写进台账：结果条上「已记入台账」那句以它为准 */
  readonly ledgerSaved: Ref<boolean>;
}

/**
 * 清空上一次执行留下的状态（换文件、重新探测时调用）：节点、探测结果、结果条与流水线都回到起点
 * @param state - 页面状态
 */
export const resetRunStateOf = (state: HotState): void => {
  state.nodes.value = [];
  state.probes.value = [];
  state.classFiles.value = [];
  state.majorVersion.value = null;
  state.diffs.value = [];
  state.confirmVisible.value = false;
  state.confirmation.value = null;
  state.result.value = null;
  state.lastRunNodes.value = [];
  state.ledgerSaved.value = false;
  state.stages.value = { compile: 'idle', upload: 'idle', hash: 'idle', replace: 'idle' };
  state.phase.value = 'idle';
};

/**
 * 目标 JVM 的主版本号：取所选节点所在服务器的最小值
 *
 * class 必须兼容所有目标 JVM，所以约束来自版本最老的那台，不能取最大值。
 * 任何一台选中服务器取不到版本号都返回 null：不能把未知版本排除在约束之外，
 * 否则可能把高版本 class 推给一台更老的 JVM。
 * @param selected - 勾选的节点
 * @param probes - 各服务器的探测结果
 * @returns 主版本号；任一选中服务器探测不到时为 null
 */
export const targetJavaMajorOf = (
  selected: readonly HotNode[],
  probes: readonly ServerProbe[],
): number | null => {
  const majors: number[] = [];
  for (const node of selected) {
    const probe = probes.find((item) => item.serverId === node.target.serverId);
    const major = parseJavaMajorVersion(probe?.env?.javaVersion ?? null);
    if (major === null) return null;
    majors.push(major);
  }
  return majors.length === 0 ? null : Math.min(...majors);
};

/**
 * 执行前的三道拦截：服务器上没有 Arthas 版本、登录用户既不是 root 也不是进程属主、
 * 编译用的 JDK 比目标 JVM 新（class 主版本号会高于目标 JVM）
 * @param selected - 勾选的节点
 * @param probes - 各服务器的探测结果
 * @param servers - 全部服务器
 * @param project - 识别出的项目
 * @returns 拦截原因；没有问题时为 null
 */
export const preflightReasonOf = (
  selected: readonly HotNode[],
  probes: readonly ServerProbe[],
  servers: readonly ServerConfig[],
  project: ProjectConfig | null,
): string | null => {
  if (selected.length === 0) return '没有勾选任何节点';
  for (const node of selected) {
    const server = servers.find((item) => item.id === node.target.serverId);
    if (server === undefined) continue;
    const probe = probes.find((item) => item.serverId === server.id);
    if (probe === undefined || probe.status !== 'ok' || probe.env === null) continue;
    if (!probe.env.bootJarExists) {
      return `${server.name} 上没有 arthas-boot.jar，请到「服务器」页检查 boot jar 路径后再执行`;
    }
    if (probe.env.arthasVersions.length === 0) {
      return `${server.name} 上没有安装 Arthas（登录用户 ~/.arthas/lib 下没有任何版本），请到「Arthas」页安装后再执行`;
    }
    const reason = ownerBlockReason(effectiveUserOf(server.username, server.startText), {
      pid: node.target.pid,
      user: node.target.user,
      command: node.target.command,
      startedAt: node.target.startedAt,
    });
    if (reason !== null) return reason;
  }
  const target = targetJavaMajorOf(selected, probes);
  if (target === null) {
    return '无法确定目标 JVM 的 Java 版本，请重新探测并检查服务器 java -version 后再执行';
  }
  if (project !== null) {
    const jdkMajor = javaMajorOfJdkHome(project.javaHome);
    if (jdkMajor !== null && jdkMajor > target) {
      return `项目用的 JDK 是 Java ${jdkMajor}，目标节点是 Java ${target}：编译产物的 class 主版本号会高于目标 JVM，执行会被拒绝。请把项目的 JAVA_HOME 换成 JDK ${target} 或更低`;
    }
  }
  return null;
};

/**
 * 参与本次热更新的服务器：按勾选的节点去重
 * @param selected - 勾选的节点
 * @param servers - 全部服务器
 * @returns 服务器列表
 */
export const uniqueServersOf = (
  selected: readonly HotNode[],
  servers: readonly ServerConfig[],
): ServerConfig[] => {
  const ids = new Set(selected.map((node) => node.target.serverId));
  return servers.filter((server) => ids.has(server.id));
};

/**
 * 需要取差异的节点：每台生产服务器的第一个选中节点（实施约定 §5.6）
 * @param selected - 勾选的节点
 * @param servers - 全部服务器
 * @returns 取差异用的节点
 */
export const previewNodesOf = (
  selected: readonly HotNode[],
  servers: readonly ServerConfig[],
): TargetProcess[] => {
  const prodIds = new Set(
    servers.filter((server) => server.env === 'prod').map((server) => server.id),
  );
  const taken = new Set<string>();
  const result: TargetProcess[] = [];
  for (const node of selected) {
    if (!prodIds.has(node.target.serverId)) continue;
    if (taken.has(node.target.serverId)) continue;
    taken.add(node.target.serverId);
    result.push(node.target);
  }
  return result;
};

/**
 * 汇总一次执行的结果
 * @param nodeResults - 各节点的最终结果
 * @param cancelled - 是否被中止
 * @returns 汇总结果
 */
export const summarizeRun = (
  nodeResults: readonly NodeResult[],
  cancelled: boolean,
): RunResult => {
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let failure: RunResult['failure'] = null;
  for (const item of nodeResults) {
    if (item.status === 'ok') {
      succeeded += 1;
    } else if (item.status === 'failed') {
      failed += 1;
      if (failure === null) {
        failure = {
          serverName: item.process.serverName,
          pid: item.process.pid,
          reason: item.message,
        };
      }
    } else {
      skipped += 1;
    }
  }
  return { total: nodeResults.length, succeeded, failed, skipped, cancelled, failure, error: null };
};

/**
 * 整条链路异常时的结果：节点可能一个都没执行，但结果条必须给出结论
 * @param error - 异常原因
 * @param total - 本次计划执行的节点数
 * @returns 失败结果
 */
export const failedRun = (error: string, total: number): RunResult => ({
  total,
  succeeded: 0,
  failed: 0,
  skipped: total,
  cancelled: false,
  failure: null,
  error,
});
