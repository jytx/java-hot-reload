<script setup lang="ts">
/**
 * @file 已选文件的列表：每行文件名、类全名、「刷新」与「移除」
 *
 * 从 FilePicker 拆出来：一行一个文件，行内有两个动作，单独成组件后 FilePicker 只管选与展示。
 * 「刷新」重新读一遍这个文件，按源码里的 package 与类名修正类全名（core/java/source.ts）。
 */
import type { HotFile } from './hot-rules';

/** 组件的属性 */
export interface FileRowListProps {
  /** 已选的文件 */
  readonly files: readonly HotFile[];
  /** 是否锁定（探测或执行期间，按钮禁用） */
  readonly disabled: boolean;
}

/** 行内的两个动作，交给上层处理 */
const emit = defineEmits<{
  refresh: [path: string];
  remove: [path: string];
}>();

const props = defineProps<FileRowListProps>();

/**
 * 文件名（路径的最后一段）
 * @param path - 文件路径
 * @returns 文件名
 */
const fileNameOf = (path: string): string => path.split('/').pop() ?? path;
</script>

<template>
  <ul class="file-list">
    <li v-for="file in props.files" :key="file.path" class="file-row" :data-path="file.path">
      <span class="filename" :title="file.path">{{ fileNameOf(file.path) }}</span>
      <code class="file-class ellipsis" :title="file.path">{{ file.className }}</code>
      <button
        type="button"
        class="btn mini"
        data-action="refresh-file"
        :disabled="props.disabled"
        title="重新读一遍这个文件，按内容里的包名与类名修正类全名"
        @click="emit('refresh', file.path)"
      >
        刷新
      </button>
      <button
        type="button"
        class="btn mini"
        data-action="remove-file"
        :disabled="props.disabled"
        title="从列表里移除这个文件"
        @click="emit('remove', file.path)"
      >
        移除
      </button>
    </li>
  </ul>
</template>

<style scoped>
/* 文件列表：文件多时限高滚动（约三行），把窗口高度留给下方的节点与日志 */
.file-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 76px;
}
.file-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
}
.file-class { font-size: 11px; color: var(--muted); }
</style>
