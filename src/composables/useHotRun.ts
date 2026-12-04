/**
 * @file 热更新页的状态机（组合式函数）：对外只暴露状态与动作，组件不碰 window.services
 *
 * 交互主线是「选文件（可一次选同一个模块的多个），其余自动带出，点一次完成」，所以本页的状态集中在这里。
 * 实现拆成几个模块，各管一段，都在本目录下：
 * - useHotRun.ts（本文件）：状态、派生状态与对外接口；
 * - useHotRun.probe.ts：认出项目与模块、维护文件列表；
 *   hot/probe-entries.ts：包在核心之上的用户入口；hot/server-selection.ts：勾选哪台才探测哪台；
 * - useHotRun.execute.ts：重新识别目标 → 拦截 → prepare → （生产环境确认）→ execute → 记台账。
 * 再往下的小段（节点勾选、文件列表的合并规则、中止规则、台账写入、替换收尾）在 hot/ 子目录；
 * 纯规则与文案格式化在 src/components/hot/hot-rules.ts 与 hot-format.ts。
 *
 * 状态与事件订阅都放在模块级而不是组件里：页签切换会卸载 HotPanel（App.vue 用 :key="tab"），
 * 放模块级才能在「去项目页补完模块绑定再回来」时保住已选的文件与探测结果，
 * 人不在本页时宿主推来的日志与节点结果也不会丢。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { ModuleBinding, ProjectConfig, ServerConfig } from '../types/config';
import type { LogLine, ClassFileInfo, DiffSource, NodeResult } from '../types/run';
import { onPluginEnter } from '../services/hot-client';
import { selectionSummaryOf } from '../components/hot/hot-format';
import { EMPTY_HOT_TARGET, resetRunStateOf } from '../components/hot/hot-rules';
import type {
  HotFile,
  HotNode,
  HotPhase,
  HotState,
  HotTarget,
  PipelineStages,
  RunConfirmation,
  RunResult,
  ServerProbe,
} from '../components/hot/hot-rules';
import { createExecuteActions, type ExecuteActions } from './useHotRun.execute';
import { createProbeActions, type ProbeActions } from './hot/probe-entries';
import { createSelectionActions, type SelectionActions } from './hot/node-selection';

/**
 * useHotRun() 返回的热更新页状态与动作。
 * 动作不在这里重复声明：从三组动作接口里挑出来对外暴露，每个动作的说明只在定义处写一遍
 */
export interface HotRunStore extends
  Pick<
    ProbeActions,
    | 'pick'
    | 'drop'
    | 'submit'
    | 'removeFile'
    | 'refreshFile'
    | 'reprobe'
    | 'toggleServer'
    | 'selectAll'
    | 'selectNone'
  >,
  Pick<SelectionActions, 'selectFirstOnly' | 'toggleNode'>,
  Pick<
    ExecuteActions,
    'start' | 'previewDiff' | 'closeDiffPreview' | 'confirmExecute' | 'cancelConfirm' | 'cancel' | 'retryUnfinished' | 'clearLogs'
  > {
  /** 已选的文件（按加入的顺序；全部属于同一个模块） */
  readonly files: Ref<HotFile[]>;
  /** 已选文件的类全名，与 files 一一对应 */
  readonly classNames: ComputedRef<string[]>;
  /** 文件不合法时的红字提示 */
  readonly fileError: Ref<string>;
  /** 模块没绑定到项目时的提示 */
  readonly moduleNotice: Ref<string>;
  /** 已选文件共同归属的项目 */
  readonly project: ComputedRef<ProjectConfig | null>;
  /** 已选文件共同归属的模块绑定 */
  readonly module: ComputedRef<ModuleBinding | null>;
  /** 识别出的模块目录 */
  readonly moduleName: ComputedRef<string>;
  /** 模块绑定的服务器（本地配置，未探测） */
  readonly boundServers: Ref<readonly ServerConfig[]>;
  /** 用户勾选、要探测并纳入本次热更的服务器 id */
  readonly selectedServerIds: Ref<readonly string[]>;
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
  /** 各生产服务器、各个类的差异源 */
  readonly diffs: Ref<DiffSource[]>;
  /** 生产环境确认框是否显示 */
  readonly confirmVisible: Ref<boolean>;
  /** 「代码差异」预览框是否显示（只取差异、不执行热更新的那一轮） */
  readonly diffPreviewVisible: Ref<boolean>;
  /** 本次执行的只读快照（确认框展示与实际执行共用） */
  readonly confirmation: ComputedRef<RunConfirmation | null>;
  /** 上一次执行的结果 */
  readonly result: Ref<RunResult | null>;
  /** 上一次执行的结果有没有真的写进台账 */
  readonly ledgerSaved: Ref<boolean>;
  /** 流水线四个阶段的状态 */
  readonly stages: Ref<PipelineStages>;
  /** 文件是否已被接受（列表里有文件且都合法） */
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
  /** 是否可以只看代码差异（条件与 canStart 相同：得有文件、模块与勾选节点，且当前空闲） */
  readonly canPreview: ComputedRef<boolean>;
  /** 是否有「未完成节点」可以重试 */
  readonly canRetry: ComputedRef<boolean>;
  /** 挂载时调用：确保事件已订阅（幂等）、自动填入文件 */
  init(): Promise<void>;
  /** 退订事件：仅供测试之间隔离用（组件卸载时不调用：订阅跟模块级状态常驻） */
  dispose(): void;
  /** 清空页面状态（测试隔离与调试复位） */
  reset(): void;
}

// ---- 模块级状态：任何组件调用 useHotRun() 拿到的都是同一份 ----

const state: HotState = {
  files: ref<HotFile[]>([]),
  fileError: ref(''),
  moduleNotice: ref(''),
  target: ref<HotTarget>(EMPTY_HOT_TARGET),
  boundServers: ref<readonly ServerConfig[]>([]),
  selectedServerIds: ref<readonly string[]>([]),
  probedBindingKey: ref(''),
  probes: ref<ServerProbe[]>([]),
  nodes: ref<HotNode[]>([]),
  phase: ref<HotPhase>('idle'),
  logs: ref<LogLine[]>([]),
  classFiles: ref<ClassFileInfo[]>([]),
  majorVersion: ref<number | null>(null),
  diffs: ref<DiffSource[]>([]),
  confirmVisible: ref(false),
  diffPreviewVisible: ref(false),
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

/** 文件是否已被接受（列表里有文件且都合法） */
const hasFile: ComputedRef<boolean> = computed(
  () => state.files.value.length > 0 && state.fileError.value === '',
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
/** 是否可以只看代码差异：与「一键热更新」的可用条件一致 */
const canPreview: ComputedRef<boolean> = canStart;

/** 清空页面状态：测试之间不会残留上一个用例的文件与批次 */
const reset = (): void => {
  state.files.value = [];
  state.target.value = EMPTY_HOT_TARGET;
  state.fileError.value = '';
  state.moduleNotice.value = '';
  state.boundServers.value = [];
  resetRunStateOf(state);
  state.logs.value = [];
  executeActions.reset();
  probeActions.reset();
};

/**
 * 确保事件已订阅（幂等）：订阅跟模块级状态走而不是跟组件生命周期 —— HotPanel 在页签切换时被卸载，
 * 挂载时退订再订阅的话，人不在本页时宿主推来的日志与节点结果就全丢了。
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

/** 挂载时调用：确保事件已订阅，并自动填入文件 */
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
  files: state.files,
  classNames: computed(() => state.files.value.map((file) => file.className)),
  fileError: state.fileError,
  moduleNotice: state.moduleNotice,
  project: computed(() => state.target.value.project),
  module: computed(() => state.target.value.module),
  moduleName: computed(() => state.target.value.moduleName),
  boundServers: state.boundServers,
  selectedServerIds: state.selectedServerIds,
  probes: state.probes,
  nodes: state.nodes,
  phase: state.phase,
  logs: state.logs,
  classFiles: state.classFiles,
  majorVersion: state.majorVersion,
  diffs: state.diffs,
  confirmVisible: state.confirmVisible,
  diffPreviewVisible: state.diffPreviewVisible,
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
  canPreview,
  canRetry: executeActions.canRetry,
  init,
  dispose,
  pick: probeActions.pick,
  drop: probeActions.drop,
  submit: probeActions.submit,
  removeFile: probeActions.removeFile,
  refreshFile: probeActions.refreshFile,
  reprobe: probeActions.reprobe,
  selectFirstOnly: selectionActions.selectFirstOnly,
  toggleNode: selectionActions.toggleNode,
  toggleServer: probeActions.toggleServer,
  selectAll: probeActions.selectAll,
  selectNone: probeActions.selectNone,
  start: executeActions.start,
  previewDiff: executeActions.previewDiff,
  closeDiffPreview: executeActions.closeDiffPreview,
  confirmExecute: executeActions.confirmExecute,
  cancelConfirm: executeActions.cancelConfirm,
  cancel: executeActions.cancel,
  retryUnfinished: executeActions.retryUnfinished,
  clearLogs: executeActions.clearLogs,
  reset,
});
