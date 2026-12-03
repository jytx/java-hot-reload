/**
 * @file 轻提示的共享状态（骨架提供，四个页签共用）
 *
 * 与 useConfig / useNav / useProbe 同一套约定：模块级单例，任何页面调用 useToast() 拿到的都是同一份状态，
 * 免得五个页签各写一份定时器与可见性标志。
 *
 * 用法：
 *   const { message: toastMessage, visible: toastVisible, show: showToast } = useToast();
 *   showToast('已复制到剪贴板');
 *   // 模板里：<Toast :message="toastMessage" :visible="toastVisible" />
 *   // message / visible 是 Ref，模板不会自动解包普通对象里的 Ref，需先解构成顶层绑定
 */
import { ref, type Ref } from 'vue';

/** 轻提示自动消失的时长（毫秒） */
const TOAST_MS = 2600;

/** useToast() 返回的轻提示能力 */
export interface ToastStore {
  /** 当前要显示的文字；空串表示没有 */
  readonly message: Ref<string>;
  /** 是否显示 */
  readonly visible: Ref<boolean>;
  /** 显示一条轻提示：同样的文字连续调用会重新计时 */
  show(text: string): void;
  /** 立刻收起当前轻提示 */
  hide(): void;
}

const message = ref('');
const visible = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

export const useToast = (): ToastStore => {
  const show = (text: string): void => {
    message.value = text;
    visible.value = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      visible.value = false;
    }, TOAST_MS);
  };

  const hide = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    visible.value = false;
  };

  return { message, visible, show, hide };
};
