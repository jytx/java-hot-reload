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
 * 日志区上方有一条可拖拽的分隔条：窗口高度有限，日志要够看、上面几步也要看得全，
 * 比例给个默认值（由 HotPanel 算），拖一下就能改，拖动时日志区高度实时变。
 *
 * 组件只负责展示与派发：状态与动作全在 useHotRun 里。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { ClassFileInfo, LogLine } from '../../types/run';
import { formatResultText, resultToneOf } from './hot-format';
import type { PipelineStages, RunResult } from './hot-rules';
import RunLog from './RunLog.vue';

/** 归拢后的一个类的产物 */
interface ArtifactGroup {
  readonly className: string;
  /** 这个类产出的 class 文件名（内部类也在） */
  readonly names: readonly string[];
}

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
  /** 编译产物（prepare 之后才有） */
  readonly classFiles: readonly ClassFileInfo[];
  /** 产物主版本号（prepare 之后才有） */
  readonly majorVersion: number | null;
  /** 产物主版本号对应的 Java 版本（prepare 之后才有） */
  readonly majorJavaVersion: number | null;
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
  /** 步骤区的高度上限（像素）：由 HotPanel 按面板高度的比例算出来，拖分隔条时变 */
  readonly stepsMaxHeight: number;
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
  /** 拖动分隔条后新的步骤区高度上限（像素） */
  'steps-max-change': [height: number];
}>();

/** 正在拖动分隔条 */
const resizing = ref(false);
/** 拖动开始时的指针位置与当时的步骤区上限 */
const dragStartY = ref(0);
const dragStartMax = ref(0);

/**
 * 按下分隔条：开始拖动
 * @param event - 鼠标事件
 */
const onResizeStart = (event: MouseEvent): void => {
  resizing.value = true;
  dragStartY.value = event.clientY;
  dragStartMax.value = props.stepsMaxHeight;
  // 按下就拦住默认行为：拖动时不要选中页面上的文字
  event.preventDefault();
};

/**
 * 拖动中：分隔条在步骤区下沿，往上拖步骤区变矮（日志区相应变高）
 *
 * 监听挂在 window 上：按住鼠标拖到分隔条外面也继续跟手。
 * @param event - 鼠标事件
 */
const onResizeMove = (event: MouseEvent): void => {
  if (!resizing.value) return;
  emit('steps-max-change', dragStartMax.value + (event.clientY - dragStartY.value));
};

/** 松开鼠标（或窗口失焦）：结束拖动 */
const onResizeEnd = (): void => {
  resizing.value = false;
};

onMounted(() => {
  window.addEventListener('mousemove', onResizeMove);
  window.addEventListener('mouseup', onResizeEnd);
  // 拖到窗口外松手时收不到 mouseup，失焦也要把拖动结束掉
  window.addEventListener('blur', onResizeEnd);
});

onUnmounted(() => {
  window.removeEventListener('mousemove', onResizeMove);
  window.removeEventListener('mouseup', onResizeEnd);
  window.removeEventListener('blur', onResizeEnd);
});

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

/** 按类归拢的产物：类按首次出现的顺序 */
const artifactsByClass = computed<ArtifactGroup[]>(() => {
  const classNames = [...new Set(props.classFiles.map((file) => file.className))];
  return classNames.map((className) => ({
    className,
    names: props.classFiles.filter((file) => file.className === className).map((file) => file.name),
  }));
});
</script>

<template>
  <section class="step step-execute" :class="{ dim: props.dim }">
    <div class="step-head">
      <span class="step-no">3</span>
      <span class="step-title">执行</span>
      <span class="grow" />
      <span class="muted" data-role="selection">{{ props.selectionText }}</span>
      <span v-if="props.majorVersion !== null" class="faint artifact-version">
        产物 v{{ props.majorVersion
        }}<template v-if="props.majorJavaVersion !== null">（Java {{ props.majorJavaVersion }}）</template>
      </span>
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

    <!-- 编译产物：编译完才有，按类一行（类全名 → 它的 class 文件） -->
    <ul v-if="artifactsByClass.length > 0" class="artifacts">
      <li
        v-for="artifact in artifactsByClass"
        :key="artifact.className"
        class="artifact-row"
        :data-class-name="artifact.className"
      >
        <span class="artifact-label">产物</span>
        <code class="artifact-class" :title="artifact.className">{{ artifact.className }}</code>
        <span class="faint">→</span>
        <span class="artifact-names">
          <code v-for="name in artifact.names" :key="name" :title="name">{{ name }}</code>
        </span>
      </li>
    </ul>

    <!-- 分隔条：拖动调整上方步骤区的高度上限（内容多的时候，在步骤区与日志区之间调配） -->
    <div
      class="log-resizer"
      :class="{ active: resizing }"
      data-role="log-resizer"
      title="拖动调整上方步骤区的高度上限"
      @mousedown="onResizeStart"
    ></div>

    <RunLog :logs="props.logs" @copy="emit('copy-logs')" @clear="emit('clear-logs')" />
  </section>
</template>

<style scoped>
/* 执行区是网格行里的第二行：吃掉剩余空间，日志区在执行区里伸展。
   min-height: 0 是网格项的必需项：不写的话内容会把这一行撑破，步骤区被挤下去 */
.step-execute {
  min-height: 0;
}
/* 日志框吃掉执行区里除标题、流水线与结果条之外的全部空间；日志多了在框内滚动 */
.step-execute .logbox.fill {
  flex: 1 1 auto;
  min-height: 60px;
}
/* 分隔条：日志框与上面之间的抓手。悬停时显出一条短线，拖动时整条变蓝 */
.log-resizer {
  flex: 0 0 auto;
  height: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: row-resize;
  user-select: none;
}
.log-resizer::after {
  content: '';
  width: 56px;
  height: 3px;
  border-radius: 2px;
  background: var(--border);
}
.log-resizer:hover::after,
.log-resizer.active::after {
  background: var(--info);
}
</style>
