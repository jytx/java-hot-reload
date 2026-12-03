/**
 * @file 页签导航状态（模块级单例）：当前页签与跳转参数
 *
 * 顶部页签栏与各页签共用：任何组件调用 useNav() 拿到的都是同一组 ref。
 * 页签 id 与各页根组件的对应关系固定（实施约定 §2）：hot → HotPanel、ledger → LedgerPanel、
 * servers → ServersPanel、projects → ProjectsPanel、arthas → ArthasPanel。
 */
import { ref, shallowRef, type Ref } from 'vue';

/** 页签 id */
export type TabId = 'hot' | 'ledger' | 'servers' | 'projects' | 'arthas';

/** 页签栏上的一项 */
export interface TabItem {
  readonly id: TabId;
  readonly label: string;
}

/** 页签清单，顺序即顶栏的显示顺序；热更新是默认页签 */
export const TABS: readonly TabItem[] = [
  { id: 'hot', label: '热更新' },
  { id: 'ledger', label: '台账' },
  { id: 'servers', label: '服务器' },
  { id: 'projects', label: '项目' },
  { id: 'arthas', label: 'Arthas' },
];

/** 跳转时带给目标页签的参数。每次 goTo 都整体替换：不带参数的跳转等于清空 */
export interface NavParams {
  /** 进入 Arthas 页时要预选的服务器（服务器页的「安装」入口用） */
  readonly preselectServerIds?: readonly string[];
}

/** useNav() 返回的导航状态与跳转函数 */
export interface NavStore {
  /** 当前页签 */
  readonly tab: Ref<TabId>;
  /** 最近一次跳转携带的参数；目标页签通过它读取预选等输入 */
  readonly params: Ref<NavParams>;
  /** 跳转到指定页签。每次都整体替换 params，目标页签按需读取
   * @param target - 目标页签
   * @param next - 带给目标页签的参数，省略表示不带 */
  goTo(target: TabId, next?: NavParams): void;
}

const tab = ref<TabId>('hot');
const params = shallowRef<NavParams>({});

const goTo = (target: TabId, next?: NavParams): void => {
  tab.value = target;
  params.value = { ...next };
};

export const useNav = (): NavStore => ({ tab, params, goTo });
