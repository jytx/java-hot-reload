/**
 * @file 热更新页的状态机（组合式函数）：对外只暴露状态与动作，组件不碰 window.services
 *
 * 交互主线是「选一个文件，其余自动带出，点一次完成」，所以本页的状态集中在这里。
 * 实现拆成三个模块，各管一段，都在本目录下：
 * - useHotRun.ts（本文件）：状态、派生状态与对外接口；
 * - useHotRun.probe.ts：选文件 → 识别项目与模块 → 探测目标节点；
 * - useHotRun.execute.ts：重新识别目标 → 拦截 → prepare → （生产环境确认）→ execute → 记台账。
 * 再往下的小段（节点勾选、中止规则、台账写入、替换收尾）在 hot/ 子目录；
 * 纯规则与文案格式化在 src/components/hot/hot-rules.ts 与 hot-format.ts。
 *
 * 状态与事件订阅都放在模块级而不是组件里：页签切换会卸载 HotPanel（App.vue 用 :key="tab"），
 * 放模块级才能在「去项目页补完模块绑定再回来」时保住已选的文件与探测结果，
 * 人不在本页时宿主推来的日志与节点结果也不会丢。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { ModuleBinding, ProjectConfig } from '../types/config';
import type { LogLine, ClassFileInfo, DiffSource, NodeResult } from '../types/run';
import { onPluginEnter } from '../services/hot-client';
import { selectionSummaryOf } from '../components/hot/hot-format';
import { resetRunStateOf } from '../components/hot/hot-rules';
import type {
  HotNode,
  HotPhase,
  HotState,
  HotTarget,
  PipelineStages,
  RunConfirmation,
  RunResult,
  ServerProbe,
} from '../components/hot/hot-rules';
import { createExecuteActions } from './useHotRun.execute';
import { createProbeActions } from './useHotRun.probe';
import { createSelectionActions } from './hot/node-selection';

/** useHotRun() 返回的热更新页状态与动作 */
export interface HotRunStore {
  /** 输入框里的路径 */
  readonly filePath: Ref<string>;
  /** 文件不合法时的红字提示 */
  readonly fileError: Ref<string>;
  /** 模块没绑定到项目时的提示 */
  readonly moduleNotice: Ref<string>;
  /** 识别出的项目 */
  readonly project: ComputedRef<ProjectConfig | null>;
  /** 识别出的模块绑定 */
  readonly module: ComputedRef<ModuleBinding | null>;
  /** 识别出的类全名 */
  readonly className: ComputedRef<string>;
  /** 识别出的模块目录 */
  readonly moduleName: ComputedRef<string>;
  /** 各服务器的探测结果 */
  readonly probes: Ref<ServerProbe[]>;
  /** 目标节点 */
  readonly nodes: Ref<HotNode[]>;
  /** 当前阶段 */
  readonly phase: Ref<HotPhase>;
  /** 执行日志 */
  readonly logs: Ref<LogLine[]>;
  /** 编译产物（prepare 之后才有值） */
  readonly classFiles: Ref<ClassFileInfo[]>;
  /** 产物的主版本号 */
  readonly majorVersion: Ref<number | null>;
  /** 各生产服务器的差异源 */
  readonly diffs: Ref<DiffSource[]>;
  /** 生产环境确认框是否显示 */
  readonly confirmVisible: Ref<boolean>;
  /** 本次执行的只读快照（确认框展示与实际执行共用） */
  readonly confirmation: ComputedRef<RunConfirmation | null>;
  /** 上一次执行的结果 */
  readonly result: Ref<RunResult | null>;
  /** 上一次执行的结果有没有真的写进台账 */
  readonly ledgerSaved: Ref<boolean>;
  /** 流水线四个阶段的状态 */
  readonly stages: Ref<PipelineStages>;
  /** 文件是否已被接受（已选中并解析通过） */
  readonly hasFile: ComputedRef<boolean>;
  /** 是否正在执行（执行中按钮变「中止」） */
  readonly running: ComputedRef<boolean>;
  /** 是否锁定文件与节点编辑（探测、编译、确认、执行期间） */
  readonly locked: ComputedRef<boolean>;
  /** 勾选的节点 */
  readonly selectedNodes: ComputedRef<HotNode[]>;
  /** 勾选的节点数与服务器数 */
  readonly selectionText: ComputedRef<string>;
  /** 是否可以开始执行 */
  readonly canStart: ComputedRef<boolean>;
  /** 是否有「未完成节点」可以重试 */
  readonly canRetry: ComputedRef<boolean>;
  /** 挂载时调用：确保事件已订阅（幂等）、自动填入文件 */
  init(): Promise<void>;
  /**
   * 退订事件：仅供测试之间隔离用。
   * 订阅跟模块级状态常驻，组件卸载时不调用（调了的话人不在本页时日志与节点结果就丢了）
   */
  dispose(): void;
  /** 用户点了「点击选择文件」 */
  pick(): Promise<void>;
  /** 用户拖了一个文件进来 */
  drop(file: File): Promise<void>;
  /** 用户在输入框里回车提交了路径 */
  submit(path: string): Promise<void>;
  /** 重新探测（强制连一次，忽略缓存） */
  reprobe(): Promise<void>;
  /** 全选节点 */
  selectAll(): void;
  /** 全不选节点 */
  selectNone(): void;
  /** 只留首个节点（灰度：先验一台，再全选） */
  selectFirstOnly(): void;
  /** 勾选 / 取消勾选某个节点 */
  toggleNode(serverId: string, pid: number): void;
  /** 勾选 / 取消勾选某台服务器的全部节点 */
  toggleServer(serverId: string): void;
  /** 一键热更新：拦截 → prepare → （生产环境确认）→ execute */
  start(): Promise<void>;
  /** 确认生产环境热更新 */
  confirmExecute(): Promise<void>;
  /** 取消生产环境确认，恢复可操作状态 */
  cancelConfirm(): void;
  /**
   * 中止：替换阶段当前节点做完即停；
   * 编译、上传与取差异没法中途打断，做完当前这一步就停，不进入节点替换
   */
  cancel(): void;
  /** 重试未完成节点：用同一文件重新走一遍流程，只预选失败与未执行的节点 */
  retryUnfinished(): Promise<void>;
  /** 清空日志 */
  clearLogs(): void;
  /** 清空页面状态（测试隔离与调试复位） */
  reset(): void;
}

// ---- 模块级状态：任何组件调用 useHotRun() 拿到的都是同一份 ----

const state: HotState = {
  filePath: ref(''),
  fileError: ref(''),
  moduleNotice: ref(''),
  target: ref<HotTarget>({ project: null, module: null, className: '', moduleName: '' }),
  probes: ref<ServerProbe[]>([]),
  nodes: ref<HotNode[]>([]),
  phase: ref<HotPhase>('idle'),
  logs: ref<LogLine[]>([]),
  classFiles: ref<ClassFileInfo[]>([]),
  majorVersion: ref<number | null>(null),
  diffs: ref<DiffSource[]>([]),
  confirmVisible: ref(false),
  confirmation: ref<RunConfirmation | null>(null),
  result: ref<RunResult | null>(null),
  ledgerSaved: ref(false),
  stages: ref<PipelineStages>({ compile: 'idle', upload: 'idle', hash: 'idle', replace: 'idle' }),
  lastRunNodes: ref<readonly NodeResult[]>([]),
};

const probeActions = createProbeActions(state);
const executeActions = createExecuteActions(state, probeActions);
const selectionActions = createSelectionActions(state);

/** 进度事件的退订函数；订阅跟模块级状态走，只在测试隔离时退订 */
let unsubscribe: (() => void) | null = null;
/** 插件进入事件有没有注册过：宿主不提供退订方式，每挂载一次注册一次会让一次进入触发多次自动填入 */
let enterRegistered = false;

// ---- 派生状态 ----

/** 文件是否已被接受（已选中并解析通过） */
const hasFile: ComputedRef<boolean> = computed(
  () => state.fileError.value === '' && state.filePath.value !== '',
);
/** 是否正在执行（执行中按钮变「中止」） */
const running: ComputedRef<boolean> = computed(
  () => state.phase.value === 'preparing' || state.phase.value === 'executing',
);
/** 探测、编译、确认、执行期间锁定文件与节点编辑 */
const locked: ComputedRef<boolean> = computed(
  () =>
    state.phase.value === 'probing' ||
    state.phase.value === 'preparing' ||
    state.phase.value === 'confirming' ||
    state.phase.value === 'executing',
);
/** 勾选的节点 */
const selectedNodes: ComputedRef<HotNode[]> = computed(() =>
  state.nodes.value.filter((node) => node.selected),
);
/** 勾选统计：几台服务器、几个节点 */
const selectionText: ComputedRef<string> = computed(() =>
  selectionSummaryOf(selectedNodes.value),
);
/** 是否可以开始执行 */
const canStart: ComputedRef<boolean> = computed(
  () =>
    hasFile.value &&
    state.target.value.module !== null &&
    selectedNodes.value.length > 0 &&
    !locked.value &&
    (state.phase.value === 'ready' || state.phase.value === 'finished'),
);

/** 清空页面状态：测试之间不会残留上一个用例的文件与批次 */
const reset = (): void => {
  state.filePath.value = '';
  state.fileError.value = '';
  state.moduleNotice.value = '';
  state.target.value = { project: null, module: null, className: '', moduleName: '' };
  resetRunStateOf(state);
  state.logs.value = [];
  executeActions.reset();
  probeActions.reset();
};

/**
 * 确保事件已订阅（幂等）。
 * 订阅跟模块级状态走而不是跟组件生命周期：HotPanel 在页签切换时被卸载，挂载时退订再订阅的话，
 * 人不在本页时宿主推来的日志与节点结果就全丢了，切回来看到的是一份过期状态。
 */
const ensureSubscribed = (): void => {
  if (unsubscribe === null) unsubscribe = executeActions.subscribe();
  if (!enterRegistered) {
    enterRegistered = true;
    onPluginEnter(() => {
      void probeActions.autoFill();
    });
  }
};

/**
 * 挂载时调用：确保事件已订阅，并自动填入文件
 */
const init = async (): Promise<void> => {
  ensureSubscribed();
  await probeActions.autoFill();
};

/**
 * 退订事件：仅供测试之间隔离用（宿主的插件进入事件无法退订，这里只重置「已注册」标记）
 */
const dispose = (): void => {
  if (unsubscribe !== null) unsubscribe();
  unsubscribe = null;
  enterRegistered = false;
};

/**
 * 热更新页的状态与动作。组件只从这里取数据与派发动作，不直接触碰 window.services
 * @returns 状态与动作
 */
export const useHotRun = (): HotRunStore => ({
  filePath: state.filePath,
  fileError: state.fileError,
  moduleNotice: state.moduleNotice,
  project: computed(() => state.target.value.project),
  module: computed(() => state.target.value.module),
  className: computed(() => state.target.value.className),
  moduleName: computed(() => state.target.value.moduleName),
  probes: state.probes,
  nodes: state.nodes,
  phase: state.phase,
  logs: state.logs,
  classFiles: state.classFiles,
  majorVersion: state.majorVersion,
  diffs: state.diffs,
  confirmVisible: state.confirmVisible,
  confirmation: computed(() => state.confirmation.value),
  result: state.result,
  ledgerSaved: state.ledgerSaved,
  stages: state.stages,
  hasFile,
  running,
  locked,
  selectedNodes,
  selectionText,
  canStart,
  canRetry: executeActions.canRetry,
  init,
  dispose,
  pick: probeActions.pick,
  drop: probeActions.drop,
  submit: probeActions.submit,
  reprobe: probeActions.reprobe,
  selectAll: selectionActions.selectAll,
  selectNone: selectionActions.selectNone,
  selectFirstOnly: selectionActions.selectFirstOnly,
  toggleNode: selectionActions.toggleNode,
  toggleServer: selectionActions.toggleServer,
  start: executeActions.start,
  confirmExecute: executeActions.confirmExecute,
  cancelConfirm: executeActions.cancelConfirm,
  cancel: executeActions.cancel,
  retryUnfinished: executeActions.retryUnfinished,
  clearLogs: executeActions.clearLogs,
  reset,
});
