/**
 * @file 假宿主的配置（仅开发环境）：运行选项的类型、URL 参数解析、各步时长
 *
 * URL 参数（都可选）：
 *   scenario  场景，取值见 MockScenario；不写为默认的成功路径
 *   tab       打开时定位到的页签 id（hot / ledger / servers / projects / arthas）；不写停在默认的热更新页。
 *             界面走查工具的 open 步骤约定了这个参数（scripts/lib/ui-check.mjs 文件头），实施约定 §6 未列
 *   pick      「选择文件」对话框返回的路径，可重复出现表示多选；不写表示用户取消
 *   pickDir   「选择目录」对话框返回的路径；不写表示用户取消
 *   clipboard 系统剪贴板文本（走查「进入时剪贴板是 .java 路径则自动填入」用，需 URL 编码）
 *   prod      传 1 时进入「生产部署」预置：生产服务器绑进 demo-order 模块并预装 Arthas 3.7.3，
 *             好让「生产节点 + 确认框」这条链路（走查场景 hot-prod）不依赖别的页面就能走完。
 *             不传时按实施约定 §6 的预置：生产服务器未装 Arthas、也没有部署任何模块
 *   fail      失败点，取值见 MockFailure。不传为全部成功
 *   empty     传 1 时预置数据为空（没有服务器、没有项目、台账为空），用于走查「还没有配置」的引导
 * 解析是纯函数：输入 location.search，输出选项，不读全局状态。
 */
import { TABS, type TabId } from '../composables/useNav';

/** 场景：决定假宿主在哪一步出问题（实施约定 §6） */
export type MockScenario = 'default' | 'fail' | 'diff-error' | 'slow';

/**
 * 失败点：一次只模拟一种失败，用于走查各自的错误分支
 * - probe：探测失败（连不上 / 超时）
 * - connect：测试连接失败
 * - compile：编译失败，prepare 直接以 reject 报错
 * - upload：上传失败，prepare 照常完成，但 failedServers 里有一台
 * - download：下载失败（版本列表正常）
 * - versions：版本列表失败
 */
export type MockFailure = '' | 'probe' | 'connect' | 'compile' | 'upload' | 'download' | 'versions';

/** 假宿主的运行选项 */
export interface MockOptions {
  readonly scenario: MockScenario;
  /** 打开时定位到的页签；空串表示停在默认的热更新页 */
  readonly tab: TabId | '';
  /** 文件选择框返回的路径；空数组表示用户取消 */
  readonly pickFiles: readonly string[];
  /** 目录选择框返回的路径；空数组表示用户取消 */
  readonly pickDirs: readonly string[];
  /** 系统剪贴板文本 */
  readonly clipboard: string;
  /** 生产部署预置：生产服务器绑进模块并预装 Arthas */
  readonly prodDeploy: boolean;
  /** 预置数据为空 */
  readonly empty: boolean;
  /** 模拟的失败点；空串表示不失败 */
  readonly failure: MockFailure;
}

/** parseMockOptions 的结果：解析出的选项，以及 URL 参数的问题（空数组表示参数全部合法） */
export interface ParsedMockOptions {
  readonly options: MockOptions;
  readonly errors: readonly string[];
}

/** 默认选项：成功路径、所有对话框视为取消、剪贴板为空 */
export const DEFAULT_MOCK_OPTIONS: MockOptions = Object.freeze({
  scenario: 'default',
  tab: '',
  pickFiles: [],
  pickDirs: [],
  clipboard: '',
  prodDeploy: false,
  empty: false,
  failure: '',
});

/** 全部合法的场景名 */
const SCENARIOS: readonly MockScenario[] = ['default', 'fail', 'diff-error', 'slow'];

/** 全部合法的失败点（含空串表示不失败） */
const FAILURES: readonly MockFailure[] = ['', 'probe', 'connect', 'compile', 'upload', 'download', 'versions'];

/** 默认情况下每一步的耗时（毫秒）：异步状态看得见，又不拖慢走查 */
const STEP_MS_NORMAL = 120;

/** slow 场景每一步的耗时（毫秒）：实施约定要求放大到 2 秒以上 */
const STEP_MS_SLOW = 2200;

/**
 * 把 location.search 解析为运行选项
 * @param search - URL 的查询串（含或不含开头的 ? 都可以），空串即全部默认
 * @returns 选项与参数问题。未知的 scenario / fail 记入 errors，选项按默认处理，页面照常可用
 */
export const parseMockOptions = (search: string): ParsedMockOptions => {
  const params = new URLSearchParams(search);
  const rawScenario = params.get('scenario') ?? 'default';
  const scenario = SCENARIOS.find((item) => item === rawScenario);
  const rawTab = params.get('tab') ?? '';
  const tab = TABS.find((item) => item.id === rawTab)?.id ?? '';
  const rawFailure = params.get('fail') ?? '';
  const failure = FAILURES.find((item) => item === rawFailure);
  const errors: string[] = [];
  if (scenario === undefined) errors.push(`未知的 scenario「${rawScenario}」，可用值：${SCENARIOS.join(' / ')}`);
  if (rawTab !== '' && tab === '') {
    errors.push(`未知的 tab「${rawTab}」，可用值：${TABS.map((item) => item.id).join(' / ')}`);
  }
  if (failure === undefined) errors.push(`未知的 fail「${rawFailure}」，可用值：${FAILURES.filter(Boolean).join(' / ')}`);
  return {
    options: {
      scenario: scenario ?? 'default',
      tab,
      pickFiles: params.getAll('pick'),
      pickDirs: params.getAll('pickDir'),
      clipboard: params.get('clipboard') ?? '',
      prodDeploy: params.get('prod') === '1',
      empty: params.get('empty') === '1',
      failure: failure ?? '',
    },
    errors,
  };
};

/**
 * 指定选项下每一步的耗时（毫秒）
 * @param options - 运行选项
 * @returns 一步的耗时
 */
export const stepDelayOf = (options: MockOptions): number =>
  options.scenario === 'slow' ? STEP_MS_SLOW : STEP_MS_NORMAL;

/**
 * 等待指定毫秒后完成（假宿主里所有耗时的唯一来源，测试里用假定时器推进）
 * @param ms - 等待时长
 * @returns 到时完成
 */
export const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
