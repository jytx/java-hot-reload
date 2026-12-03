/**
 * @file 热更新执行流程里的纯规则：认出「已取消」、中止时的结果与阶段、prepare 失败落在哪个阶段
 *
 * 从 useHotRun.execute.ts 拆出来：这些函数不改任何状态、不读时钟、不碰宿主，
 * 单测可以直接钉住它们；执行流程只负责在正确的时机调用。
 * composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { HotPhase, PipelineStages, RunResult } from '../../components/hot/hot-rules';

/**
 * 宿主在用户点了中止之后，以这个文案拒绝 prepare：
 * 编译被结束时（public/host/build/local-build.js 的 CANCELLED_MESSAGE），或上传、取差异做完后停下来
 * （public/host/pipeline.js）。渲染层拿不到 preload 的常量，只能按文案认；那边改了这里要跟着改。
 */
const CANCELLED_MESSAGE = '已取消';

/**
 * 一条错误文案是不是「用户点了中止」
 * 只认整条文案就是它：编译输出里出现「已取消」几个字的普通错误不能被当成中止。
 * @param message - prepare 抛出的错误文案
 * @returns 是中止时为 true
 */
export const isCancelledMessage = (message: string): boolean => message === CANCELLED_MESSAGE;

/**
 * 一轮运行被中止时的结果：没有节点失败，也不需要「重试未完成节点」
 * @param total - 本次计划执行的节点数
 * @returns 中止的结果
 */
export const cancelledRun = (total: number): RunResult => ({
  total,
  succeeded: 0,
  failed: 0,
  skipped: total,
  cancelled: true,
  failure: null,
  error: null,
});

/**
 * 一轮运行在 prepare 期间被中止后的流水线：正在进行的那个阶段没有做完，标回「未开始」；
 * 已经做完的（比如编译完、上传到一半时点了中止）保留完成状态。
 * 宿主只回一句「已取消」，不说停在哪一步，所以按点中止那一刻的阶段推算。
 * @param stages - 点中止那一刻的流水线阶段
 * @returns 流水线阶段
 */
export const restingStagesOf = (stages: PipelineStages): PipelineStages => ({
  compile: stages.compile === 'active' ? 'idle' : stages.compile,
  upload: stages.upload === 'active' ? 'idle' : stages.upload,
  hash: stages.hash === 'active' ? 'idle' : stages.hash,
  replace: stages.replace === 'active' ? 'idle' : stages.replace,
});

/**
 * 「已请求中止」的日志文案：说清楚点下去之后会发生什么
 * 编译、上传、取差异都没法中途打断，只能做完当前这一步再停；替换阶段则是当前节点做完即停。
 * @param phase - 点中止时的阶段
 * @returns 日志文案
 */
export const cancelNoticeOf = (phase: HotPhase): string =>
  phase === 'executing'
    ? '已请求中止：当前节点做完即停'
    : '已请求中止：编译、上传与取差异做完后停下，不会进入节点替换';

/**
 * prepare 抛异常时按宿主错误文案判断失败落在哪个阶段
 * @param message - prepare 抛出的错误文案
 * @returns 流水线阶段
 */
export const prepareFailureStages = (message: string): PipelineStages => {
  if (message.includes('上传失败')) {
    return { compile: 'done', upload: 'fail', hash: 'idle', replace: 'idle' };
  }
  if (message.includes('class 主版本号')) {
    return { compile: 'done', upload: 'idle', hash: 'idle', replace: 'idle' };
  }
  return { compile: 'fail', upload: 'idle', hash: 'idle', replace: 'idle' };
};
