<script setup lang="ts">
/**
 * @file 差异视图：把「服务器当前运行版本 vs 本地编译结果」的行级差异画出来
 *
 * 两边的源码都用 Arthas 自带的反编译器反编译出来，格式一致，diff 只剩真实改动。
 * 展示规则（实施约定 §5.6）：只显示变更块及其上下各 3 行，块之间用「省略若干行」的提示连起来；
 * 当前运行版本一致的服务器合并成一份展示；某台取差异失败时写明原因，不阻断确认。
 */
import { computed } from 'vue';
import { groupDiffs, groupLabelOf, type DiffGroup } from '../../core/diff-view';
import type { DiffSource } from '../../types/run';

/** 组件的属性 */
export interface DiffViewProps {
  /** 各生产服务器的差异源 */
  readonly diffs: readonly DiffSource[];
  /** 变更块上下各保留几行 */
  readonly contextLines: number;
}

const props = defineProps<DiffViewProps>();

/** 按「当前运行版本一致」合并后的分组 */
const groups = computed<DiffGroup[]>(() => groupDiffs(props.diffs, props.contextLines));

/**
 * 差异行的前缀符号
 * @param change - 行类型
 * @returns 符号
 */
const signOf = (change: 'context' | 'add' | 'del'): string => {
  if (change === 'add') return '+';
  if (change === 'del') return '-';
  return ' ';
};
</script>

<template>
  <div v-if="groups.length === 0" class="muted">没有可展示的差异</div>

  <div v-for="(group, index) in groups" :key="index" class="diff-group">
    <div class="muted diff-group-name">{{ groupLabelOf(group) }}</div>
    <div v-if="group.error !== null" class="danger-text diff-error">取差异失败：{{ group.error }}</div>
    <div v-else-if="group.rows.length === 0" class="muted">当前版本与本地编译结果一致</div>
    <div v-else class="diff">
      <template v-for="(row, rowIndex) in group.rows" :key="rowIndex">
        <div v-if="row.kind === 'gap'" class="diff-gap">…（省略 {{ row.omitted }} 行未变更）</div>
        <div v-else class="diff-line" :class="row.change">
          <span class="diff-ln" :title="row.change === 'del' ? '旧版本行号' : '新版本行号'">
            {{ row.change === 'del' ? '旧' : '新' }}{{ row.lineNumber }}
          </span>
          <span>{{ signOf(row.change) }} {{ row.text }}</span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 一组差异：服务器名 + 差异正文 */
.diff-group + .diff-group {
  margin-top: 10px;
}
.diff-group-name {
  font-size: 12px;
  margin-bottom: 4px;
}
.diff-error {
  font-size: 12px;
}
/* 差异正文限高并自己滚动：确认框的「取消 / 确认执行」按钮要一直留在视野里 */
.diff {
  max-height: 300px;
}
</style>
