<script setup lang="ts">
/**
 * @file 轻提示（骨架提供，四个页签共用）：底部浮出的一行文字，几秒后自动消失
 *
 * 用法：
 *   const { message: toastMessage, visible: toastVisible, show: showToast } = useToast();
 *   showToast('已复制到剪贴板');
 *   <Toast :message="toastMessage" :visible="toastVisible" />
 *
 * 样式用全局的 .toast 与过渡类（src/styles/main.css 第十节），这个组件不带自己的样式。
 * 组件本身只负责把消息显示出来并按 visible 变化播过渡；「几秒后自动消失」由 useToast 计时。
 */
import { onMounted, onUnmounted } from 'vue';

/** 轻提示的属性 */
export interface ToastProps {
  /** 要显示的文字；空串表示不显示 */
  message: string;
  /** 是否显示（由 useToast 维护） */
  visible: boolean;
}

const props = defineProps<ToastProps>();

/** 消息变化时把滚动位置复位，避免长消息显示不全 */
const onUpdated = (): void => {
  const element = document.querySelector('.toast');
  if (element instanceof HTMLElement) element.scrollTop = 0;
};

onMounted(() => {
  document.addEventListener('visibilitychange', onUpdated);
});

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onUpdated);
});
</script>

<template>
  <transition name="toast">
    <div v-if="props.visible && props.message !== ''" class="toast">{{ props.message }}</div>
  </transition>
</template>
