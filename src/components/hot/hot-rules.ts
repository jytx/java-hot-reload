/**
 * @file 热更新页的类型定义与纯规则：状态形状、结果汇总
 *
 * 这里全是「不改入参、不碰全局状态」的纯函数与类型，与热更新页绑定，所以放在页签目录下
 * （实施约定 §4：页签专属的格式化函数放各自的 src/components/<页签>/ 下）。
 * 文案格式化在同目录的 hot-format.ts；执行前的检查在 src/composables/hot/run-preflight.ts；
 * 状态机在 src/composables/useHotRun*.ts。
 */
import type { Ref } from 'vue';
import type { ModuleBinding, ProjectConfig, ServerConfig } from '../../types/config';
import type {
  ClassFileInfo,
  DiffSource,
  LogLine,
  NodeResult,
  RunStatus,
  TargetProcess,
} from '../../types/run';
import type { ProbeProcess, ServerEnvInfo } from '../../types/probe';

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
 * 一轮运行的目的
 * - execute：完整热更 —— prepare 之后按环境决定弹确认框还是直接替换，最后记台账；
 * - preview：只取差异 —— prepare 之后弹出只读的差异框就收场，不替换任何 class，也不记台账。
 */
export type RunMode = 'execute' | 'preview';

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
  /** 本次要热更的全部类全名 */
  readonly classNames: readonly string[];
  readonly classCount: number;
  readonly startedAt: number;
}

/** 已选的一个 Java 文件与识别出的类 */
export interface HotFile {
  /** 规范化后的绝对路径 */
  readonly path: string;
  /** 类全名 */
  readonly className: string;
}

/**
 * 已选文件共同归属的项目与模块
 * 一次只能热更同一个模块的文件（目标节点是按模块探测的），所以全部文件共用这一份
 */
export interface HotTarget {
  /** 识别出的项目 */
  readonly project: ProjectConfig | null;
  /** 识别出的模块绑定；模块还没绑定到项目里时为 null */
  readonly module: ModuleBinding | null;
  /** 识别出的模块目录（相对工程根） */
  readonly moduleName: string;
}

/** 还没有任何选择时的目标 */
export const EMPTY_HOT_TARGET: HotTarget = { project: null, module: null, moduleName: '' };

/** 热更新页的全部响应式状态：流程模块都通过它读写 */
export interface HotState {
  /** 已选的文件（按加入的顺序；全部属于同一个模块） */
  readonly files: Ref<HotFile[]>;
  readonly fileError: Ref<string>;
  readonly moduleNotice: Ref<string>;
  readonly target: Ref<HotTarget>;
  /** 模块绑定的服务器（本地配置，不需要连服务器就能列出来） */
  readonly boundServers: Ref<readonly ServerConfig[]>;
  /** 用户勾选、要探测并纳入本次热更的服务器 id */
  readonly selectedServerIds: Ref<readonly string[]>;
  /** 页面上的探测结果是按哪一份绑定探测出来的（空串 = 还没探测过） */
  readonly probedBindingKey: Ref<string>;
  readonly probes: Ref<ServerProbe[]>;
  readonly nodes: Ref<HotNode[]>;
  readonly phase: Ref<HotPhase>;
  readonly logs: Ref<LogLine[]>;
  readonly classFiles: Ref<ClassFileInfo[]>;
  readonly majorVersion: Ref<number | null>;
  readonly diffs: Ref<DiffSource[]>;
  readonly confirmVisible: Ref<boolean>;
  /** 「代码差异」预览框是否显示：只取差异、不执行热更新的那一轮 */
  readonly diffPreviewVisible: Ref<boolean>;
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
 * 清掉上一轮的探测结果（重新探测时调用）：节点、探测结果、结果条与流水线都回到起点
 *
 * 不动用户勾选的服务器：重新探测的正是用户已经选好的那几台。
 * @param state - 页面状态
 */
export const resetProbeStateOf = (state: HotState): void => {
  state.nodes.value = [];
  state.probes.value = [];
  resetRoundStateOf(state);
  state.phase.value = 'idle';
};

/**
 * 清空上一次执行留下的状态（换文件、重新探测时调用）：节点、探测结果、服务器勾选、结果条与流水线都回到起点
 * @param state - 页面状态
 */
export const resetRunStateOf = (state: HotState): void => {
  resetProbeStateOf(state);
  state.selectedServerIds.value = [];
};

/**
 * 新一轮运行开始前清空上一轮的结果。
 * 节点与探测结果不在这里清：那两项由重新识别与重新探测负责，清了会让目标凭空消失。
 * @param state - 页面状态
 */
export const resetRoundStateOf = (state: HotState): void => {
  state.logs.value = [];
  state.classFiles.value = [];
  state.majorVersion.value = null;
  state.diffs.value = [];
  state.confirmVisible.value = false;
  state.diffPreviewVisible.value = false;
  state.confirmation.value = null;
  state.result.value = null;
  state.ledgerSaved.value = false;
  state.lastRunNodes.value = [];
  state.stages.value = { compile: 'idle', upload: 'idle', hash: 'idle', replace: 'idle' };
};

/**
 * 清掉上一轮的产物与结果（文件重新识别之后用）。
 *
 * 产物是上一次编译出来的，类全名变了就与它对不上号；结果条与台账标记也跟着失效。
 * 节点与探测结果不动：模块归属没变，目标节点还是那些。
 * @param state - 页面状态
 */
export const resetArtifactsOf = (state: HotState): void => {
  state.classFiles.value = [];
  state.majorVersion.value = null;
  state.result.value = null;
  state.ledgerSaved.value = false;
  state.stages.value = { compile: 'idle', upload: 'idle', hash: 'idle', replace: 'idle' };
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
