<script setup lang="ts">
/**
 * @file 生产环境确认框：所选节点里有生产环境的服务器时，编译上传后弹这个框
 *
 * 与 common/ConfirmDialog 不是一回事：那个只做删除二次确认（纯文本），
 * 这个要放差异正文，所以自己写（实施约定 §2）。
 *
 * 框里展示「服务器当前运行版本 vs 本地编译结果」的差异：当前版本一致的服务器合并成一份；
 * 某台取差异失败时写明原因，但仍然允许确认执行。
 */
import { computed, onMounted, onUnmounted } from 'vue';
import type { DiffSource } from '../../types/run';
import { groupDiffs } from '../../core/diff-view';
import DiffView from './DiffView.vue';

/** 组件的属性 */
export interface DiffConfirmProps {
  /** 要热更新的类全名 */
  readonly className: string;
  /** 本次替换的 class 文件数 */
  readonly classCount: number;
  /** 参与本次热更新的服务器数 */
  readonly serverCount: number;
  /** 参与本次热更新的节点数 */
  readonly nodeCount: number;
  /** 生产环境服务器名 */
  readonly prodServerNames: readonly string[];
  /** 各生产服务器的差异源 */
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
const stats = computed(() => {
  let added = 0;
  let removed = 0;
  for (const group of groupDiffs(props.diffs, props.contextLines)) {
    added += group.stats.added;
    removed += group.stats.removed;
  }
  return { added, removed };
});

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
    <div class="dialog" role="alertdialog" aria-modal="true" aria-label="确认热更新到生产环境">
      <h3 class="dlg-title">确认热更新到生产环境</h3>
      <p class="dlg-text">
        将把 <code>{{ props.className }}</code>（{{ props.classCount }} 个 class）热更新到
        {{ props.serverCount }} 台服务器的 {{ props.nodeCount }} 个节点，其中
        <b>{{ props.prodServerNames.join('、') }}</b> 为生产环境。
      </p>
      <div class="between diff-head">
        <span class="dlg-sub">变更差异 · 服务器当前运行版本 → 本地编译结果</span>
        <span class="mono">
          <span class="ok-text">+{{ stats.added }}</span>
          <span class="danger-text">−{{ stats.removed }}</span>
        </span>
      </div>
      <DiffView :diffs="props.diffs" :context-lines="props.contextLines" />
      <div class="between diff-foot">
        <span class="faint">为取差异已连接各服务器的首个节点；测试环境服务器不经过此确认</span>
        <span class="btn-group">
          <button type="button" class="btn" @click="emit('cancel')">取消</button>
          <button type="button" class="btn primary" data-action="confirm" @click="emit('confirm')">确认执行</button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.diff-head {
  margin: 10px 0 4px;
}
.diff-foot {
  margin-top: 10px;
}
</style>
