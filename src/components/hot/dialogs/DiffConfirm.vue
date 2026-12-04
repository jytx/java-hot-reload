<script setup lang="ts">
/**
 * @file 热更新前的确认框：开了「提交前对比」的服务器，替换 class 之前先确认
 *
 * 与 common/ConfirmDialog 不是一回事：那个只做删除二次确认（纯文本），
 * 这个要放差异正文，所以自己写（实施约定 §2）。
 *
 * 框里展示「服务器当前运行版本 vs 本地编译结果」的差异：当前版本一致的服务器合并成一份；
 * 某台取差异失败时写明原因，但仍然允许确认执行。
 * 一次热更多个文件时列出全部类，差异按类分节（分节在 DiffView 里）。
 */

import { computed, onMounted, onUnmounted } from 'vue';
import type { DiffSource } from '../../../types/run';
import { groupDiffsByClass, totalDiffStatsOf } from '../../../core/diff-view';
import DiffView from '../DiffView.vue';

/** 组件的属性 */
export interface DiffConfirmProps {
  /** 本次要热更的全部类全名 */
  readonly classNames: readonly string[];
  /** 本次替换的 class 文件数 */
  readonly classCount: number;
  /** 参与本次热更新的服务器数 */
  readonly serverCount: number;
  /** 参与本次热更新的节点数 */
  readonly nodeCount: number;
  /** 开了「提交前对比」的服务器名 */
  readonly compareServerNames: readonly string[];
  /** 各服务器、各个类的差异源 */
  readonly diffs: readonly DiffSource[];
  /** 变更块上下各保留几行 */
  readonly contextLines: number;
}

const props = defineProps<DiffConfirmProps>();

/** 确认与取消 */
const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

/** 增删行数统计（用于标题右侧的 +12 −3）：按合并后的分组算，与正文展示的一致 */
const stats = computed(() => totalDiffStatsOf(groupDiffsByClass(props.diffs, props.contextLines)));

/** 是否一次热更多个类：标题的措辞与是否列出类名都看它 */
const multiClass = computed(() => props.classNames.length > 1);

/** 按 Esc 取消：弹窗是模态的，键盘操作要跟得上 */
const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') emit('cancel');
};

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="mask" @click.self="emit('cancel')">
    <div class="dialog" role="alertdialog" aria-modal="true" aria-label="确认热更新">
      <h3 class="dlg-title">确认热更新</h3>
      <p class="dlg-text">
        <template v-if="multiClass">
          将把 {{ props.classNames.length }} 个类（共 {{ props.classCount }} 个 class）热更新到
        </template>
        <template v-else>
          将把 <code>{{ props.classNames[0] }}</code>（{{ props.classCount }} 个 class）热更新到
        </template>
        {{ props.serverCount }} 台服务器的 {{ props.nodeCount }} 个节点，其中
        <b>{{ props.compareServerNames.join('、') }}</b> 开启了提交前对比。
      </p>
      <ul v-if="multiClass" class="dlg-classes" data-role="class-list">
        <li v-for="className in props.classNames" :key="className"><code>{{ className }}</code></li>
      </ul>
      <div class="between diff-head">
        <span class="dlg-sub">变更差异 · 服务器当前运行版本 → 本地编译结果</span>
        <span class="mono">
          <span class="ok-text">+{{ stats.added }}</span>
          <span class="danger-text">−{{ stats.removed }}</span>
        </span>
      </div>
      <div class="diff-scroll">
        <DiffView :diffs="props.diffs" :context-lines="props.contextLines" />
      </div>
      <div class="between diff-foot">
        <span class="faint">为取差异已连接各服务器的首个节点；未开启提交前对比的服务器直接替换</span>
        <span class="btn-group">
          <button type="button" class="btn" @click="emit('cancel')">取消</button>
          <button type="button" class="btn primary" data-action="confirm" @click="emit('confirm')">确认执行</button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 多个类时逐个列出 */
.dlg-classes {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 12px;
  max-height: 96px;
  overflow-y: auto;
}
.diff-head {
  margin: 10px 0 4px;
}
/* 差异正文整体限高并自己滚动：一次热更多个类时正文会有好几节，按钮要一直留在视野里 */
.diff-scroll {
  max-height: 420px;
  overflow-y: auto;
}
.diff-foot {
  margin-top: 10px;
}
</style>
