<script setup lang="ts">
/**
 * @file 删除二次确认弹窗：四个页面共用（服务器、项目、台账、热更新的「删除」都要用）
 *
 * 归属：骨架提供，各页组直接用，不要各写一份。
 * 用途只限**删除二次确认**：一段纯文本说明 + 取消 / 确认两个按钮。
 * 生产环境热更新的确认框不放这里——它要放 diff 正文，用热更新页自己的组件
 * （约定 §2 里叫 DiffConfirm），两者不是一回事，不要互相误用。
 *
 * 用法：
 *   <ConfirmDialog
 *     v-if="pendingDelete"
 *     title="删除服务器"
 *     message="确定删除「xxx」吗？删除后无法恢复。"
 *     confirm-text="删除"
 *     cancel-text="取消"
 *     danger
 *     @confirm="doDelete"
 *     @cancel="pendingDelete = null"
 *   />
 *
 * 所有属性都是必传的，不用默认值：工作区 AGENTS.md 要求默认值由工厂函数显式填充，
 * 不用函数默认参数（props 的默认值同理）。要「删除」以外的语义就显式传 danger=false。
 *
 * 样式用全局的 .mask / .dialog / .dlg-title / .dlg-text（src/styles/main.css 第十节），
 * 所以这个组件不带自己的样式。
 */
import { onMounted, onUnmounted } from 'vue';
import { useToast } from '../../composables/useToast';

/** 弹窗属性 */
export interface ConfirmDialogProps {
  /** 弹窗标题 */
  title: string;
  /** 说明文字：写清楚删的是什么、会失去什么 */
  message: string;
  /** 确认按钮的文字 */
  confirmText: string;
  /** 取消按钮的文字 */
  cancelText: string;
  /** 确认按钮是否用危险样式（.btn.danger）：删除类操作为 true */
  danger: boolean;
}

const props = defineProps<ConfirmDialogProps>();

/** 确认与取消各抛一个事件，由调用方决定做什么 */
const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

/** 按 Esc 取消：弹窗是模态的，键盘操作要跟得上 */
const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') emit('cancel');
};

onMounted(() => {
  // 弹窗是当前操作的上下文，打开时清掉上一次操作的轻提示，避免旧消息浮在确认框上
  useToast().hide();
  document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="mask" @click.self="emit('cancel')">
    <div class="dialog" role="alertdialog" aria-modal="true" :aria-label="props.title">
      <h3 class="dlg-title">{{ props.title }}</h3>
      <p class="dlg-text">{{ props.message }}</p>
      <div class="btn-group" style="margin-top: 14px; justify-content: flex-end">
        <button type="button" class="btn" @click="emit('cancel')">{{ props.cancelText }}</button>
        <button
          type="button"
          class="btn"
          :class="props.danger ? 'danger' : 'primary'"
          @click="emit('confirm')"
        >
          {{ props.confirmText }}
        </button>
      </div>
    </div>
  </div>
</template>
