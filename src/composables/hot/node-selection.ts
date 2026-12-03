/**
 * @file 热更新页的节点勾选（组合式函数）：全选 / 全不选 / 仅首个 / 单个与整台服务器的勾选
 *
 * 从 useHotRun.probe.ts 拆出来：那一文件管的是「识别与探测」，勾选是独立的一组状态操作，
 * 放一起会超过 300 行的上限。状态由 useHotRun.ts 创建后传进来（工厂函数），本模块不持有自己的状态。
 * composables/ 目录已满 8 个文件，所以热更新页的补充模块放在这个子目录下。
 */
import type { HotState } from '../../components/hot/hot-rules';
import { isLockedPhase } from '../../components/hot/hot-rules';

/** 节点勾选的动作 */
export interface SelectionActions {
  /** 全选节点 */
  selectAll(): void;
  /** 全不选节点 */
  selectNone(): void;
  /** 只留首个节点（灰度：先验一台，验证后再「全选」点一次） */
  selectFirstOnly(): void;
  /** 勾选 / 取消勾选某个节点 */
  toggleNode(serverId: string, pid: number): void;
  /** 勾选 / 取消勾选某台服务器的全部节点 */
  toggleServer(serverId: string): void;
}

/** 创建节点勾选的动作 */
export const createSelectionActions = (state: HotState): SelectionActions => {
  /** 探测、编译、确认、执行期间不允许改勾选 */
  const isLocked = (): boolean => isLockedPhase(state.phase.value);

  /** 全选节点 */
  const selectAll = (): void => {
    if (isLocked()) return;
    for (const node of state.nodes.value) node.selected = true;
  };

  /** 全不选节点 */
  const selectNone = (): void => {
    if (isLocked()) return;
    for (const node of state.nodes.value) node.selected = false;
  };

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
  };

  /** 勾选 / 取消勾选某台服务器的全部节点 */
  const toggleServer = (serverId: string): void => {
    if (isLocked()) return;
    const related = state.nodes.value.filter((item) => item.target.serverId === serverId);
    if (related.length === 0) return;
    const target = !related.every((item) => item.selected);
    for (const item of related) item.selected = target;
  };

  return { selectAll, selectNone, selectFirstOnly, toggleNode, toggleServer };
};
