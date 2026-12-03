<script setup lang="ts">
/**
 * @file 差异视图：把「服务器当前运行版本 vs 本地编译结果」的行级差异画出来
 *
 * 两边的源码都是同一个入口 HrDecompile 反编译出来的（服务器当前运行版本来自 dump 落盘的字节码），格式一致，diff 只剩真实改动。
 * 展示规则（实施约定 §5.6）：只显示变更块及其上下各 3 行，块之间用「省略若干行」的提示连起来；
 * 当前运行版本一致的服务器合并成一份展示；某台取差异失败时写明原因，不阻断确认。
 * 一次热更多个文件时按类分节，每节有自己的服务器合并与失败说明；只有一个类时不显示类名小节标题。
 */
import { computed } from 'vue';
import { groupDiffsByClass, groupLabelOf, type ClassDiffSection } from '../../core/diff-view';
import type { DiffSource } from '../../types/run';

/** 组件的属性 */
export interface DiffViewProps {
  /** 各生产服务器、各个类的差异源 */
  readonly diffs: readonly DiffSource[];
  /** 变更块上下各保留几行 */
  readonly contextLines: number;
}

const props = defineProps<DiffViewProps>();

/** 按类分节、节内按「当前运行版本一致」合并后的分组 */
const sections = computed<ClassDiffSection[]>(() => groupDiffsByClass(props.diffs, props.contextLines));

/** 一次热更多个类时每个分节要显示类名，只有一个类时由确认框的标题说明 */
const showClassNames = computed(() => sections.value.length > 1);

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
  <div v-if="sections.length === 0" class="muted">没有可展示的差异</div>

  <section
    v-for="section in sections"
    :key="section.className"
    class="diff-class"
    :class="{ multi: showClassNames }"
    :data-class-name="section.className"
  >
    <div v-if="showClassNames" class="diff-class-name">类 <code>{{ section.className }}</code></div>

    <div v-for="(group, index) in section.groups" :key="index" class="diff-group">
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
  </section>
</template>

<style scoped>
/* 类与类之间留出间隔：一次热更多个文件时确认框里会有好几节 */
.diff-class + .diff-class {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.diff-class-name {
  font-size: 12px;
  margin-bottom: 6px;
}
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
/* 一次热更多个类时每一节矮一些：几节合起来由确认框的差异区统一滚动，不至于一个类占满 */
.diff-class.multi .diff {
  max-height: 220px;
}
</style>
