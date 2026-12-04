<script setup lang="ts">
/**
 * @file 「代码差异」预览框：只展示差异，不执行热更新
 *
 * 与 dialogs/DiffConfirm 的区别：那个是生产环境热更前的确认框（确认后才替换 class），
 * 这个是「代码差异」按钮走完编译上传与取差异之后的只读展示，只有「关闭」一个动作，
 * 任何情况下都不会替换 class、不记台账。
 *
 * 正文与生产确认框共用 DiffView（按类分节、变更块上下各几行上下文、当前版本一致的服务器合并）。
 */
import { computed, onMounted, onUnmounted } from 'vue';
import type { DiffSource } from '../../../types/run';
import { groupDiffsByClass, totalDiffStatsOf } from '../../../core/diff-view';
import DiffView from '../DiffView.vue';

/** 组件的属性 */
export interface DiffPreviewProps {
  /** 本次编译的全部类全名 */
  readonly classNames: readonly string[];
  /** 本次编译产出的 class 文件数 */
  readonly classCount: number;
  /** 取差异的服务器数 */
  readonly serverCount: number;
  /** 取差异的节点数 */
  readonly nodeCount: number;
  /** 各服务器、各个类的差异源 */
  readonly diffs: readonly DiffSource[];
  /** 变更块上下各保留几行 */
  readonly contextLines: number;
}

const props = defineProps<DiffPreviewProps>();

/** 关闭 */
const emit = defineEmits<{
  close: [];
}>();

/** 增删行数统计（标题右侧的 +12 −3）：按合并后的分组算，与正文展示的一致 */
const stats = computed(() => totalDiffStatsOf(groupDiffsByClass(props.diffs, props.contextLines)));

/** 是否一次编译多个类：标题的措辞与是否列出类名都看它 */
const multiClass = computed(() => props.classNames.length > 1);

/** 按 Esc 关闭：弹窗是模态的，键盘操作要跟得上 */
const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') emit('close');
};

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="mask" @click.self="emit('close')">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="代码差异">
      <h3 class="dlg-title">代码差异</h3>
      <p class="dlg-text">
        <template v-if="multiClass">
          {{ props.classNames.length }} 个类共 {{ props.classCount }} 个 class，
        </template>
        <template v-else>
          <code>{{ props.classNames[0] }}</code>（{{ props.classCount }} 个 class），
        </template>
        已编译并上传到 {{ props.serverCount }} 台服务器，取了 {{ props.nodeCount }} 个节点上
        正在运行的版本与本次编译结果的差异。
        <b>本次不会替换任何 class，也不记入台账。</b>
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
        <span class="faint">为取差异已连接各服务器的首个节点</span>
        <span class="btn-group">
          <button type="button" class="btn primary" data-action="close-diff" @click="emit('close')">关闭</button>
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
/* 差异正文整体限高并自己滚动：一次编译多个类时正文会有好几节，按钮要一直留在视野里 */
.diff-scroll {
  max-height: 420px;
  overflow-y: auto;
}
.diff-foot {
  margin-top: 10px;
}
</style>
