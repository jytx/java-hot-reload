/**
 * @file 热更新台账的写入（组合式函数）：一轮执行结束后把节点结果落库，成功与失败都记
 *
 * 从 useHotRun.execute.ts 拆出：写台账要读状态、调配置存储，单独放一个文件让执行流程保持在 300 行以内。
 * 写入结果要如实返回：存储抛错时结果条不能还写「已记入台账」。
 * composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { LedgerRecord } from '../../types/config';
import type { NodeResult } from '../../types/run';
import { generateId } from '../../types/config';
import { useConfig } from '../useConfig';
import type { HotState } from '../../components/hot/hot-rules';
import type { LogPusher } from '../useHotRun.events';
import { DIFF_CONTEXT_LINES } from '../../core/diff-view';
import { buildLedgerDiffs } from '../../core/ledger/diff';

/** 写台账的函数：返回有没有真的写进去 */
export type LedgerWriter = (nodeResults: readonly NodeResult[], durationMs: number) => boolean;

/**
 * 创建写台账的函数
 * @param state - 页面状态
 * @param pushLog - 追加一行日志的函数（写入失败时把原因写进日志）
 * @returns 写台账的函数；没写进去时为 false，原因已在日志里
 */
export const createLedgerWriter = (state: HotState, pushLog: LogPusher): LedgerWriter => (
  nodeResults,
  durationMs,
) => {
  const { project, module } = state.target.value;
  if (project === null || module === null) {
    pushLog('warn', '没有识别出项目与模块，这一轮没有记台账');
    return false;
  }
  const record: LedgerRecord = {
    id: generateId(),
    at: Date.now(),
    projectId: project.id,
    projectName: project.name,
    moduleDir: module.moduleDir,
    // 以执行那一刻页面上的文件列表为准：一次热更多个文件时一条记录里有多个类
    classNames: state.files.value.map((file) => file.className),
    classFiles: state.classFiles.value.map((item) => item.name),
    nodes: [...nodeResults],
    durationMs,
    released: false,
    // 本次热更的代码差异（行级）：开了「提交前对比」的服务器在替换前取了差异，
    // 这里一并记下来，事后在台账里能看出「这次到底改了什么」
    diffs: buildLedgerDiffs(state.diffs.value, DIFF_CONTEXT_LINES),
  };
  const config = useConfig();
  try {
    config.saveLedger([record, ...config.ledger.value]);
    return true;
  } catch (err) {
    pushLog('warn', `台账写入失败：${(err as Error).message}`);
    return false;
  }
};
