/**
 * @file 热更新页的布局规则：步骤区与执行日志各占多少高度
 *
 * 窗口高度有限，步骤①（选文件）、步骤②（目标节点）与执行日志都在同一屏里。
 * 日志区按比例占面板高度，剩下的都归步骤区；中间那条分隔条可以拖，拖完存的是百分比，
 * 窗口拉大拉小时日志区的高度跟着比例走，不用重新拖。
 *
 * 纯函数（不改入参、不碰全局状态）+ 一个观察面板高度的组合式。
 * 页面骨架在 HotPanel.vue，执行区在 HotExecuteStep.vue。
 */
import { onMounted, onUnmounted, ref, type Ref } from 'vue';

/** 日志区默认占面板高度的百分比：步骤区要看得全，日志也要够用 */
export const DEFAULT_LOG_PERCENT = 24;
/** 日志区高度的上下限（像素）：太矮看不清，太高就把步骤区挤没了 */
export const MIN_LOG_HEIGHT = 110;
/** 步骤区至少要留的高度（像素）：步骤①的文件列表与步骤②的节点列表都要能看 */
export const MIN_STEPS_HEIGHT = 160;
/** 日志区占比的上下限（百分比）：留出步骤区的空间，也留出日志区的空间 */
export const MIN_LOG_PERCENT = 10;
export const MAX_LOG_PERCENT = 75;

/**
 * 按面板高度与比例算日志区高度
 * @param panelHeight - 面板高度（像素）
 * @param percent - 日志区占面板高度的百分比
 * @returns 日志区高度（像素）；面板还没量到高度时给最小值
 */
export const logHeightOf = (panelHeight: number, percent: number): number => {
  if (panelHeight <= 0) return MIN_LOG_HEIGHT;
  // 上限要给步骤区留够高度；面板太矮时先保日志区的最小高度
  const maxHeight = Math.max(MIN_LOG_HEIGHT, panelHeight - MIN_STEPS_HEIGHT);
  const wanted = Math.round((panelHeight * percent) / 100);
  return Math.min(maxHeight, Math.max(MIN_LOG_HEIGHT, wanted));
};

/**
 * 拖动分隔条后的新高度换算成百分比
 * @param height - 新的日志区高度（像素）
 * @param panelHeight - 面板高度（像素）
 * @returns 百分比（已钳在允许范围内）
 */
export const logPercentOf = (height: number, panelHeight: number): number => {
  if (panelHeight <= 0) return DEFAULT_LOG_PERCENT;
  return Math.min(MAX_LOG_PERCENT, Math.max(MIN_LOG_PERCENT, (height / panelHeight) * 100));
};

/**
 * 观察面板高度：窗口大小变了，日志区高度要跟着变
 *
 * 老宿主可能没有 ResizeObserver（测试环境也没有），量不到高度时日志区用最小高度，不影响使用。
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
