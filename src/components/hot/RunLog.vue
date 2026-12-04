<script setup lang="ts">
/**
 * @file 热更新页的执行日志区：随 hr:log 事件滚动追加，右上角有「复制」「清空」
 *
 * 组件只展示：日志由上层传进来，「复制」「清空」抛事件给上层处理。
 * 新行进来时把滚动位置拉到最底，否则用户看不到最新的那几行。
 */
import { nextTick, ref, watch } from 'vue';
import type { LogLine } from '../../types/run';
import { formatLogTime } from './hot-format';

/** 组件的属性 */
export interface RunLogProps {
  /** 日志行 */
  readonly logs: readonly LogLine[];
  /** 日志框高度（像素）：由上层按面板高度的比例算出来，拖分隔条时变 */
  readonly height: number;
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

// 日志框高度变了（拖分隔条）也贴底：不然放大日志区时最后几行会悬在半空
watch(
  () => props.height,
  async () => {
    await scrollToBottom();
  },
);
</script>

<template>
  <div class="logbox fill" :style="{ height: `${props.height}px` }">
    <div class="log-head">
      <span>执行日志</span>
      <span class="faint log-hint">拖动上沿可调高度</span>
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
