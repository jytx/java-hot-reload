/**
 * @file 热更新页的布局规则：步骤区与执行日志各占多少高度
 *
 * 窗口高度有限，步骤①（选文件）、步骤②（目标节点）与执行日志都在同一屏里。两块的分界：
 * - 步骤区按内容高度占位：内容少就紧凑（下面不会空出一片），内容多了在自己的框里滚动；
 * - 执行区吃掉剩下的全部空间，但不低于「日志区的最小高度」——这个最小高度由用户拖分隔条调。
 *
 * 拖分隔条往上是给步骤区腾地方（步骤内容完整显示，日志区变小），往下拖是给日志区腾地方。
 *
 * 纯函数（不改入参、不碰全局状态）+ 一个观察面板高度的组合式。
 * 页面骨架在 HotPanel.vue，执行区在 HotExecuteStep.vue。
 */
import { onMounted, onUnmounted, ref, type Ref } from 'vue';

/** 日志区最小高度默认占面板高度的百分比：默认给步骤区留够地方 */
export const DEFAULT_LOG_MIN_PERCENT = 47;
/** 日志区最小高度的上下限（百分比）：再小步骤区也放不下内容，再大日志就没用了 */
export const MIN_LOG_MIN_PERCENT = 20;
export const MAX_LOG_MIN_PERCENT = 80;
/**
 * 日志区最小高度的下限（像素）：执行区的固定部分（标题、流水线、结果条、产物）约 178，
 * 加上日志框本身要留 60 —— 再小执行区就被内容撑破，底下的日志会被面板裁掉
 */
export const MIN_LOG_MIN_HEIGHT = 240;

/**
 * 按面板高度与比例算日志区的最小高度
 * @param panelHeight - 面板高度（像素）
 * @param percent - 最小高度占面板高度的百分比
 * @returns 最小高度（像素）；面板还没量到高度时按绝对下限处理
 */
export const logMinHeightOf = (panelHeight: number, percent: number): number => {
  if (panelHeight <= 0) return MIN_LOG_MIN_HEIGHT;
  const byPercent = Math.round((panelHeight * percent) / 100);
  return Math.max(MIN_LOG_MIN_HEIGHT, byPercent);
};

/**
 * 拖动分隔条后的新高度换算成百分比
 * @param height - 新的日志区最小高度（像素）
 * @param panelHeight - 面板高度（像素）
 * @returns 百分比（已钳在允许范围内）
 */
export const logMinPercentOf = (height: number, panelHeight: number): number => {
  if (panelHeight <= 0) return DEFAULT_LOG_MIN_PERCENT;
  return Math.min(MAX_LOG_MIN_PERCENT, Math.max(MIN_LOG_MIN_PERCENT, (height / panelHeight) * 100));
};

/**
 * 观察面板高度：窗口大小变了，日志区的最小高度要跟着变
 *
 * 老宿主可能没有 ResizeObserver（测试环境也没有），量不到高度时用默认的最小高度。
 * @param element - 面板元素（模板里 ref 绑上去的那个）
 * @returns 面板高度（像素）的引用
 */
export const usePanelHeight = (element: Ref<HTMLElement | null>): Ref<number> => {
  const height = ref(0);
  let observer: ResizeObserver | null = null;

  onMounted(() => {
    if (typeof ResizeObserver !== 'function') return;
    const target = element.value;
    if (target === null) return;
    observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      height.value = entry === undefined ? 0 : entry.contentRect.height;
    });
    observer.observe(target);
  });

  onUnmounted(() => {
    observer?.disconnect();
    observer = null;
  });

  return height;
};
