/**
 * @file 热更新页的节点勾选（组合式函数）：仅首个 / 单个节点的勾选
 *
 * 从 useHotRun.probe.ts 拆出来：那一文件管的是「识别与探测」，勾选是独立的一组状态操作，
 * 放一起会超过 300 行的上限。状态由 useHotRun.ts 创建后传进来（工厂函数），本模块不持有自己的状态。
 * 勾选整台服务器不在这里：那一动作要连带触发探测，属于探测流程（useHotRun.probe.ts）。
 * composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { HotState } from '../../components/hot/hot-rules';
import { isLockedPhase } from '../../components/hot/hot-rules';

/** 节点勾选的动作 */
export interface SelectionActions {
  /** 只留首个节点（灰度：先验一台，验证后再「全选」点一次） */
  selectFirstOnly(): void;
  /** 勾选 / 取消勾选某个节点 */
  toggleNode(serverId: string, pid: number): void;
}

/** 创建节点勾选的动作 */
export const createSelectionActions = (state: HotState): SelectionActions => {
  /** 探测、编译、确认、执行期间不允许改勾选 */
  const isLocked = (): boolean => isLockedPhase(state.phase.value);

  /** 只留首个节点 */
  const selectFirstOnly = (): void => {
    if (isLocked()) return;
    const first = state.nodes.value[0];
    for (const node of state.nodes.value) node.selected = first !== undefined && node === first;
  };

  /** 勾选 / 取消勾选某个节点 */
  const toggleNode = (serverId: string, pid: number): void => {
    if (isLocked()) return;
    const node = state.nodes.value.find(
      (item) => item.target.serverId === serverId && item.target.pid === pid,
    );
    if (node === undefined) return;
    node.selected = !node.selected;
    // 勾上节点就把这台服务器也纳入范围：否则「节点选了、服务器没选」两处状态会打架
    if (node.selected && !state.selectedServerIds.value.includes(serverId)) {
      state.selectedServerIds.value = [...state.selectedServerIds.value, serverId];
    }
  };

  return { selectFirstOnly, toggleNode };
};
