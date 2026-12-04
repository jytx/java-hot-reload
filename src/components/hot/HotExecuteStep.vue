<script setup lang="ts">
/**
 * @file 热更新页步骤 ③：执行（两个按钮 + 流水线 + 结果条 + 日志）
 *
 * 从 HotPanel 拆出来：这一块自成一段（按钮、流水线、日志），拆开后 HotPanel 只剩页面骨架。
 *
 * 两个入口：
 * - 「代码差异」：走编译、上传、取差异，弹出只读的差异框就收场，不替换任何 class；
 * - 「一键热更新」：走完整流程，含生产环境确认与逐节点替换。
 * 两个按钮的可用条件一样：得有文件、模块与勾选的节点，且当前不忙。
 *
 * 组件只负责展示与派发：状态与动作全在 useHotRun 里。
 */
import { computed } from 'vue';
import type { LogLine } from '../../types/run';
import { formatResultText, resultToneOf } from './hot-format';
import type { PipelineStages, RunResult } from './hot-rules';
import RunLog from './RunLog.vue';

/** 组件的属性 */
export interface HotExecuteStepProps {
  /** 流水线四个阶段的状态 */
  readonly stages: PipelineStages;
  /** 上一次执行的结果；没有结果时不显示结果条 */
  readonly result: RunResult | null;
  /** 上一次执行的结果有没有真的写进台账 */
  readonly ledgerSaved: boolean;
  /** 执行日志 */
  readonly logs: readonly LogLine[];
  /** 是否正在执行（执行中主按钮变「中止」） */
  readonly running: boolean;
  /** 是否可以一键热更新 */
  readonly canStart: boolean;
  /** 是否可以只看代码差异 */
  readonly canPreview: boolean;
  /** 是否有「未完成节点」可以重试 */
  readonly canRetry: boolean;
  /** 勾选统计：几台服务器、几个节点 */
  readonly selectionText: string;
  /** 没有选文件时整块置灰 */
  readonly dim: boolean;
  /** 可以改节点勾选（不在忙的时候） */
  readonly canEdit: boolean;
}

const props = defineProps<HotExecuteStepProps>();

/** 执行流程的动作 */
const emit = defineEmits<{
  run: [];
  preview: [];
  retry: [];
  'select-first': [];
  'copy-logs': [];
  'clear-logs': [];
}>();

/** 流水线四个阶段的标题 */
const STAGE_TITLES: readonly { readonly key: keyof PipelineStages; readonly label: string }[] = [
  { key: 'compile', label: '编译' },
  { key: 'upload', label: '上传' },
  { key: 'hash', label: '解析 Hash' },
  { key: 'replace', label: '热替换' },
];

/** 结果条文案与色调（没有结果时为空串） */
const resultText = computed(() =>
  props.result === null ? '' : formatResultText(props.result, props.ledgerSaved),
);
const resultTone = computed(() =>
  props.result === null ? 'info' : resultToneOf(props.result),
);
</script>

<template>
  <section class="step step-execute" :class="{ dim: props.dim, quiet: props.logs.length === 0 }">
    <div class="step-head">
      <span class="step-no">3</span>
      <span class="step-title">执行</span>
      <span class="grow" />
      <span class="muted" data-role="selection">{{ props.selectionText }}</span>
      <button type="button" class="btn" data-action="select-first" :disabled="!props.canEdit" @click="emit('select-first')">
        仅首个节点
      </button>
      <button type="button" class="btn" data-action="preview-diff" :disabled="!props.canPreview" @click="emit('preview')">
        代码差异
      </button>
      <button
        type="button"
        class="btn primary"
        data-action="run"
        :class="{ danger: props.running }"
        :disabled="!props.running && !props.canStart"
        @click="emit('run')"
      >
        {{ props.running ? '中止' : '一键热更新' }}
      </button>
    </div>

    <div class="card tight between">
      <span class="pipeline">
        <template v-for="(stage, index) in STAGE_TITLES" :key="stage.key">
          <span class="pipeline-item" :class="props.stages[stage.key]">
            <i>{{ props.stages[stage.key] === 'done' ? '✓' : props.stages[stage.key] === 'fail' ? '!' : '' }}</i>
            {{ stage.label }}
          </span>
          <span v-if="index < STAGE_TITLES.length - 1" class="pipeline-arrow">—</span>
        </template>
      </span>
      <button
        v-if="props.canRetry"
        type="button"
        class="btn"
        data-action="retry"
        @click="emit('retry')"
      >
        重试未完成节点
      </button>
    </div>

    <div v-if="props.result !== null" class="resultbar" :class="resultTone">
      <b>{{ resultText }}</b>
    </div>

    <RunLog :logs="props.logs" @copy="emit('copy-logs')" @clear="emit('clear-logs')" />
  </section>
</template>

<style scoped>
/* 执行区固定在底部；日志给定独立高度，行数增加时只在日志框内滚动 */
.step-execute {
  flex: 0 0 auto;
}
.step-execute .logbox.fill {
  flex: 0 0 170px;
  height: 170px;
  max-height: 170px;
}
/* 日志为空时（还没执行）日志框只留表头和一行「（空）」 */
.step-execute.quiet .logbox.fill {
  flex-basis: 64px;
  height: 64px;
  max-height: 64px;
}
</style>
