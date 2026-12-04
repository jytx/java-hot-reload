/**
 * @file 热更新页的布局规则：步骤区的高度上限与执行日志的保底高度
 *
 * 窗口高度有限，步骤①（选文件）、步骤②（目标节点）与执行日志都在同一屏里。三者的分界：
 * - 步骤区按内容高度占位（内容少就紧凑，不在下面留白），内容多了压到上限并在内部滚动；
 * - 执行日志吃掉剩下的全部空间（日志会一直长，看得越多越好），但不低于保底高度。
 * 中间那条分隔条拖的就是「步骤区的高度上限」：内容多的时候，拖它能在步骤区与日志区之间调配。
 *
 * 纯函数（不改入参、不碰全局状态）+ 一个观察面板高度的组合式。
 * 页面骨架在 HotPanel.vue，执行区在 HotExecuteStep.vue。
 */
import { onMounted, onUnmounted, ref, type Ref } from 'vue';

/** 步骤区高度上限默认占面板高度的百分比：默认放得很宽，让步骤内容按原样显示 */
export const DEFAULT_STEPS_PERCENT = 90;
/** 步骤区高度上限的上下限（百分比）：留得住内容，也留得住日志区 */
export const MIN_STEPS_PERCENT = 20;
export const MAX_STEPS_PERCENT = 90;
/** 执行日志的保底高度（像素）：再少就看不见日志了 */
export const MIN_LOG_HEIGHT = 110;

/**
 * 按面板高度与比例算步骤区的高度上限
 * @param panelHeight - 面板高度（像素）
 * @param percent - 上限占面板高度的百分比
 * @returns 步骤区的高度上限（像素）；面板还没量到高度时按不限处理
 */
export const stepsMaxHeightOf = (panelHeight: number, percent: number): number => {
  if (panelHeight <= 0) return 0;
  return Math.round((panelHeight * percent) / 100);
};

/**
 * 拖动分隔条后的新上限换算成百分比
 * @param height - 新的步骤区高度上限（像素）
 * @param panelHeight - 面板高度（像素）
 * @returns 百分比（已钳在允许范围内）
 */
export const stepsPercentOf = (height: number, panelHeight: number): number => {
  if (panelHeight <= 0) return DEFAULT_STEPS_PERCENT;
  return Math.min(MAX_STEPS_PERCENT, Math.max(MIN_STEPS_PERCENT, (height / panelHeight) * 100));
};

/**
 * 观察面板高度：窗口大小变了，步骤区的上限要跟着变
 *
 * 老宿主可能没有 ResizeObserver（测试环境也没有），量不到高度时步骤区不限高，日志区保底。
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
