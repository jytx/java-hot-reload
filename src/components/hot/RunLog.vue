<script setup lang="ts">
/**
 * @file 热更新页的执行日志区：随 hr:log 事件滚动追加，右上角有「复制」「清空」
 *
 * 组件只展示：日志由上层传进来，「复制」「清空」抛事件给上层处理。
 * 新行进来时把滚动位置拉到最底，否则用户看不到最新的那几行。
 * 日志框的高度由上层的布局决定（步骤区与日志区之间那条分隔条能拖），
 * 高度变了也保持贴底：不然放大日志区时最后几行会悬在半空。
 */
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { LogLine } from '../../types/run';
import { formatLogTime } from './hot-format';

/** 组件的属性 */
export interface RunLogProps {
  /** 日志行 */
  readonly logs: readonly LogLine[];
}

const props = defineProps<RunLogProps>();

/** 「复制」「清空」交给上层处理 */
const emit = defineEmits<{
  copy: [];
  clear: [];
}>();

/** 日志滚动容器 */
const box = ref<HTMLElement | null>(null);

/** 把滚动位置拉到最底：用户要看到最新的那几行 */
const scrollToBottom = async (): Promise<void> => {
  await nextTick();
  const element = box.value;
  if (element === null) return;
  element.scrollTop = element.scrollHeight;
};

// 有新日志时滚到底部
watch(
  () => props.logs.length,
  async () => {
    await scrollToBottom();
  },
);

/** 日志框尺寸观察器：高度变了（拖分隔条）也贴底 */
let observer: ResizeObserver | null = null;

onMounted(() => {
  if (typeof ResizeObserver !== 'function') return;
  const element = box.value;
  if (element === null) return;
  observer = new ResizeObserver(() => {
    void scrollToBottom();
  });
  observer.observe(element);
});

onUnmounted(() => {
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <div class="logbox fill">
    <div class="log-head">
      <span>执行日志</span>
      <span class="faint log-hint">拖动上沿可调上方步骤区的高度</span>
      <span class="grow" />
      <span class="btn-group">
        <button type="button" class="btn mini" @click="emit('copy')">复制</button>
        <button type="button" class="btn mini" @click="emit('clear')">清空</button>
      </span>
    </div>
    <div ref="box" class="log-lines">
      <div v-if="props.logs.length === 0" class="log-empty">（空）</div>
      <div v-for="(line, index) in props.logs" :key="index" class="log-line" :class="line.level">
        <span class="log-time">{{ formatLogTime(line.time) }}</span>
        <span class="log-text" :class="line.level">{{ line.text }}</span>
      </div>
    </div>
  </div>
</template>
