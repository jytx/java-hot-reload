/**
 * @file Arthas 页的服务器勾选状态（模块级，与 useConfig / useNav 同一套约定）
 *
 * 为什么放在模块级而不是组件里：App.vue 用 :key="tab" 挂载页根组件，切换页签会把本页组件卸载重建
 * （src/App.vue:93），组件里的状态随之丢失——用户手动取消勾选的生产服务器，离开再回到本页会被重新勾上，
 * 随后一点「推送并安装」就把 Arthas 装到了生产机上。模块级状态在页签切换时不会丢。
 *
 * 勾选的规则：
 * 1. 有预选（服务器页的「安装」入口带过来）时，只勾预选的那几台；
 * 2. 没有预选且第一次进页面时，默认全勾（布局图里三台都是勾上的）；
 * 3. 之后没有预选时保持用户的选择不动，只把已经从服务器列表里删掉的 id 清掉。
 */
import { ref, type Ref } from 'vue';

/** 勾选了哪些服务器 */
const selectedServerIds = ref<string[]>([]);

/** 是否已经初始化过：第一次进页面默认全勾，之后保留用户的选择 */
let initialized = false;

/** useArthasSelection() 返回的勾选状态 */
export interface ArthasSelection {
  /** 勾选的服务器 id */
  readonly selectedServerIds: Ref<string[]>;
  /**
   * 应用一次勾选
   * @param serverIds - 当前全部服务器的 id
   * @param preselectIds - 预选的服务器 id；没有预选时传空数组
   */
  apply(serverIds: readonly string[], preselectIds: readonly string[]): void;
  /**
   * 勾选 / 取消勾选一台服务器
   * @param serverId - 服务器 id
   */
  toggle(serverId: string): void;
  /** 清空状态（重新初始化）：测试之间要互不影响时用 */
  reset(): void;
}

/**
 * useArthasSelection() 返回的勾选状态（模块级单例，任何组件拿到的是同一份）
 * @returns 勾选状态
 */
export const useArthasSelection = (): ArthasSelection => ({
  selectedServerIds,
  apply: (serverIds: readonly string[], preselectIds: readonly string[]): void => {
    if (preselectIds.length > 0) {
      // 预选优先：只勾预选的那些（预选里没有的服务器已经被删掉了，忽略）
      selectedServerIds.value = preselectIds.filter((id) => serverIds.includes(id));
      initialized = true;
      return;
    }
    if (!initialized) {
      selectedServerIds.value = [...serverIds];
      initialized = true;
      return;
    }
    // 没有预选：保留用户的选择，只去掉已经从服务器列表里删掉的 id
    selectedServerIds.value = selectedServerIds.value.filter((id) => serverIds.includes(id));
  },
  toggle: (serverId: string): void => {
    selectedServerIds.value = selectedServerIds.value.includes(serverId)
      ? selectedServerIds.value.filter((id) => id !== serverId)
      : [...selectedServerIds.value, serverId];
  },
  reset: (): void => {
    selectedServerIds.value = [];
    initialized = false;
  },
});
