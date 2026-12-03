/**
 * @file 热更新页的文案格式化（纯函数）：结果条、节点状态、服务器汇总、勾选统计
 *
 * 与 hot-rules.ts 分开：这些函数只服务界面显示，与业务规则无关；
 * 放在页签目录下（实施约定 §4），组件直接调用，不在组件里写字符串拼接。
 */
import type { HotNode, RunResult } from './hot-rules';

/** 徽标与状态点的色调 */
export type Tone = 'ok' | 'warn' | 'danger' | 'info';

/**
 * 截断过长文字
 * @param text - 原文
 * @param max - 最大长度
 * @returns 截断后的文字
 */
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * 结果条文案
 * @param result - 执行结果
 * @param ledgerSaved - 这一次的结果有没有真的写进台账（存储抛错时为 false，不能还写「已记入台账」）
 * @returns 文案
 */
export const formatResultText = (result: RunResult, ledgerSaved: boolean): string => {
  if (result.error !== null) return `本次热更新失败：${result.error}（完整输出见下方日志）`;
  if (result.total === 0) return '没有执行任何节点';
  if (result.failed > 0 && result.failure !== null) {
    const reason = result.failure.reason === '' ? '' : ` — ${result.failure.reason}`;
    return `${result.succeeded}/${result.total} 节点成功后已停止：${result.failure.serverName} / PID ${result.failure.pid}${reason}（完整输出见下方日志）`;
  }
  if (result.cancelled) return `已中止：${result.succeeded}/${result.total} 个节点已完成，其余未执行`;
  if (result.skipped > 0) return `${result.succeeded}/${result.total} 节点成功，${result.skipped} 个未执行`;
  return ledgerSaved
    ? `${result.succeeded}/${result.total} 节点成功，已记入台账`
    : `${result.succeeded}/${result.total} 节点成功，但没能记入台账（原因见下方日志）`;
};

/**
 * 结果条色调
 * @param result - 执行结果
 * @returns 色调
 */
export const resultToneOf = (result: RunResult): 'ok' | 'fail' | 'info' =>
  result.failed > 0 || result.error !== null ? 'fail' : result.cancelled ? 'info' : 'ok';

/**
 * 节点状态文案
 * @param node - 节点
 * @returns 文案
 */
export const formatNodeState = (node: HotNode): string => {
  if (node.status === 'running') return '执行中';
  if (node.status === 'ok') {
    return node.classLoaderHash === null ? '成功' : `成功 · ${node.classLoaderHash}`;
  }
  if (node.status === 'failed') {
    // 状态列只有 150px 宽，失败原因要截短；完整原因在结果条与日志里
    return node.message === '' ? '失败' : `失败 · ${clip(node.message, 18)}`;
  }
  if (node.status === 'skipped') return '未执行';
  return '待执行';
};

/**
 * 节点状态圆点的色调
 * @param status - 节点状态
 * @returns 色调（idle 表示没有状态点）
 */
export const nodeStateToneOf = (status: HotNode['status']): 'ok' | 'fail' | 'skip' | 'run' | 'idle' => {
  if (status === 'ok') return 'ok';
  if (status === 'failed') return 'fail';
  if (status === 'running') return 'run';
  if (status === 'skipped') return 'skip';
  return 'idle';
};

/**
 * 服务器行的汇总文案（没匹配到进程、全部成功、部分失败各一种）
 * @param nodes - 该服务器下的节点
 * @returns 色调与文案
 */
export const serverStateOf = (nodes: readonly HotNode[]): { readonly tone: Tone; readonly label: string } => {
  if (nodes.length === 0) return { tone: 'warn', label: '没有匹配的进程' };
  const failed = nodes.filter((node) => node.status === 'failed').length;
  const skipped = nodes.filter((node) => node.status === 'skipped').length;
  const succeeded = nodes.filter((node) => node.status === 'ok').length;
  if (failed > 0) {
    const tail = skipped > 0 ? `，${skipped} 个未执行` : '';
    return { tone: 'danger', label: `${succeeded} 个成功，${failed} 个失败${tail}` };
  }
  if (skipped === nodes.length) return { tone: 'info', label: `${skipped} 个未执行` };
  if (succeeded === nodes.length) return { tone: 'ok', label: '全部成功' };
  return { tone: 'info', label: `${nodes.length} 个节点` };
};

/**
 * 勾选统计文案：几台服务器、几个节点
 * @param selected - 勾选的节点
 * @returns 文案
 */
export const selectionSummaryOf = (selected: readonly HotNode[]): string => {
  const serverCount = new Set(selected.map((node) => node.target.serverId)).size;
  return `${serverCount} 台服务器，${selected.length} 个节点`;
};

/**
 * 日志时间戳的显示文本（时:分:秒）
 * @param time - 毫秒时间戳
 * @returns 时间文本
 */
export const formatLogTime = (time: number): string => {
  const date = new Date(time);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

/** ps 的 lstart 里月份名与月份的对应（用于把启动时间压成「11-28 09:12」这种短格式） */
const MONTH_NUMBERS: ReadonlyMap<string, number> = new Map([
  ['Jan', 1],
  ['Feb', 2],
  ['Mar', 3],
  ['Apr', 4],
  ['May', 5],
  ['Jun', 6],
  ['Jul', 7],
  ['Aug', 8],
  ['Sep', 9],
  ['Oct', 10],
  ['Nov', 11],
  ['Dec', 12],
]);

/**
 * 进程启动时间的显示文本：把 ps 的 lstart 原文压成「11-28 09:12」
 *
 * lstart 形如「Sat Nov 28 09:12:10 2026」（星期、月、日、时间、年）；
 * 认不出来时原样返回，不做猜测。
 * @param startedAt - ps 的 lstart 原文
 * @returns 显示文本
 */
export const formatStartedAt = (startedAt: string): string => {
  const parts = startedAt.trim().split(/\s+/);
  if (parts.length < 5) return startedAt;
  const month = MONTH_NUMBERS.get(parts[1] ?? '');
  const day = parts[2] ?? '';
  const time = parts[3] ?? '';
  if (month === undefined || !/^\d{1,2}$/.test(day) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) {
    return startedAt;
  }
  return `启动 ${month}-${day} ${time.slice(0, 5)}`;
};
