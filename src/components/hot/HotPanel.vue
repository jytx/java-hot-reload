<script setup lang="ts">
/**
 * @file 热更新页（页签 hot）的根组件：三个步骤 + 执行日志 + 生产环境确认框
 *
 * 交互主线是「选文件（可一次选同一个模块的多个）→ 勾选要热更的服务器 → 点一次完成」：
 * ① 选文件（拖拽 / 点击选择 / 粘贴路径后回车）；② 目标节点（列出绑定的服务器，勾选哪台才探测哪台）；
 * ③ 执行（拦截 → 编译上传 → 生产环境确认 → 逐节点替换），见 HotExecuteStep。
 * 未选文件时 ②③ 两区置灰；没有服务器或没有项目时给出到对应页添加的引导。
 *
 * 高度分配见 style 里的注释：步骤区按内容高度占位，执行区吃掉剩余空间，中间那条分隔条可以拖。
 *
 * 组件只负责展示与派发：状态与动作全在 useHotRun（src/composables/useHotRun.ts）里。
 */
import { computed, onMounted, ref } from 'vue';
import { useConfig } from '../../composables/useConfig';
import { useNav } from '../../composables/useNav';
import { useToast } from '../../composables/useToast';
import { useHotRun } from '../../composables/useHotRun';
import { copyText } from '../../services/hot-client';
import { javaVersionOfClassMajor } from '../../core/java-version';
import { DIFF_CONTEXT_LINES } from '../../core/diff-view';
import { createClickGuard, DOUBLE_CLICK_MS } from '../common/click-guard';
import {
  DEFAULT_LOG_MIN_PERCENT,
  logMinHeightOf,
  logMinPercentOf,
  usePanelHeight,
} from './layout/hot-layout';
import DiffConfirm from './dialogs/DiffConfirm.vue';
import DiffPreviewDialog from './dialogs/DiffPreviewDialog.vue';
import FilePicker from './FilePicker.vue';
import HotExecuteStep from './HotExecuteStep.vue';
import NodePicker from './NodePicker.vue';
import Toast from '../common/Toast.vue';

const hot = useHotRun();
const config = useConfig();
const nav = useNav();
const toast = useToast();

/** 主按钮在点击守卫里的键 */
const PRIMARY_KEY = 'hot-primary';

/** 面板元素：用来量高度 */
const panelRef = ref<HTMLElement | null>(null);
/** 面板高度（像素）：窗口大小变了，日志区的最小高度要跟着变 */
const panelHeight = usePanelHeight(panelRef);
/** 日志区最小高度占面板高度的百分比：拖分隔条改它，窗口缩放后比例不变 */
const logMinPercent = ref(DEFAULT_LOG_MIN_PERCENT);

/** 日志区的最小高度（像素）：它是执行区那一行的下限 */
const logMinHeight = computed<number>(() => logMinHeightOf(panelHeight.value, logMinPercent.value));

/**
 * 拖动分隔条后的新高度：换算成百分比存起来，窗口缩放时高度跟着比例走
 * @param height - 新的日志区最小高度（像素）
 */
const onLogMinChange = (height: number): void => {
  logMinPercent.value = logMinPercentOf(height, panelHeight.value);
};

/** 产物主版本号对应的 Java 版本 */
const majorJavaVersion = computed(() =>
  hot.majorVersion.value === null ? null : javaVersionOfClassMajor(hot.majorVersion.value),
);

/** 没有服务器或没有项目时的引导 */
const guide = computed<{ readonly text: string; readonly tab: 'servers' | 'projects' } | null>(() => {
  if (config.projects.value.length === 0) {
    return {
      text: '还没有配置项目：请到「项目」页添加工程根目录、mvn 路径与模块绑定（进程特征、部署服务器）',
      tab: 'projects',
    };
  }
  if (config.servers.value.length === 0) {
    return {
      text: '还没有配置服务器：请到「服务器」页添加服务器（SSH 连接、Arthas 与 Java 路径）',
      tab: 'servers',
    };
  }
  return null;
});

/** 确认框展示的只读快照：与 confirmExecute 实际执行的目标完全一致 */
const confirmServerCount = computed(() => hot.confirmation.value?.servers.length ?? 0);
const confirmNodeCount = computed(() => hot.confirmation.value?.targets.length ?? 0);
const confirmClassNames = computed(() => hot.confirmation.value?.classNames ?? []);
const confirmClassCount = computed(() => hot.confirmation.value?.classCount ?? 0);
/** 确认框里列出的「开了提交前对比」的服务器名 */
const confirmCompareServerNames = computed(() =>
  (hot.confirmation.value?.servers ?? [])
    .filter((server) => server.compareBeforeApply)
    .map((server) => server.name),
);

/** 「代码差异」预览框展示的只读快照 */
const previewClassNames = computed(() => hot.classNames.value);
const previewClassCount = computed(() => hot.classFiles.value.length);
/** 取差异涉及的服务器数：同一台服务器上多个类各有一条差异，按服务器去重 */
const previewServerCount = computed(() => new Set(hot.diffs.value.map((item) => item.serverId)).size);
/** 取差异涉及的节点数：按「服务器 + 进程号」去重 */
const previewNodeCount = computed(
  () => new Set(hot.diffs.value.map((item) => `${item.serverId}/${item.pid}`)).size,
);

/** 主按钮的点击守卫 */
const primaryGuard = createClickGuard(DOUBLE_CLICK_MS);

/**
 * 主按钮：执行中变「中止」。
 * 「一键热更新」被双击时，第二下往往落在按钮已经变成「中止」之后，不拦就会刚启动又被中止；
 * 状态机自己也会拦住并发的两次启动，这里只管别把双击的后半下当成「中止」。
 */const onPrimary = (): void => {
  const now = Date.now();
  if (hot.running.value) {
    if (!primaryGuard.isRecent(PRIMARY_KEY, now)) hot.cancel();
    return;
  }
  primaryGuard.hit(PRIMARY_KEY, now);
  void hot.start();
};

/** 「代码差异」：走编译上传与取差异，弹只读差异框，不执行热更新 */
const onPreview = (): void => {
  primaryGuard.hit('hot-preview', Date.now());
  void hot.previewDiff();
};

/** 复制日志到剪贴板 */
const onCopyLogs = (): void => {
  const text = hot.logs.value.map((line) => line.text).join('\n');
  copyText(text);
  toast.show(text === '' ? '日志是空的' : '日志已复制到剪贴板');
};

// 只订阅不退订：状态与订阅都在模块级，页签切走再切回来时日志与节点结果不能丢（见 useHotRun.ts）
onMounted(() => {
  void hot.init();
});
</script>

<template>
  <div
    ref="panelRef"
    class="panel hot-panel"
    :style="{ '--log-min': logMinHeight > 0 ? `${logMinHeight}px` : '280px' }"
  >
    <!-- 上方步骤区按内容高度占位（内容少就紧凑，不在下面留白），执行日志吃掉剩下的空间 -->
    <div class="hot-scroll">
      <!-- 没有服务器 / 没有项目时的引导 -->
      <div v-if="guide !== null" class="card between guide">
        <span class="muted">{{ guide.text }}</span>
        <button type="button" class="btn" @click="nav.goTo(guide.tab, {})">
          去{{ guide.tab === 'projects' ? '项目' : '服务器' }}页
        </button>
      </div>

      <!-- ① 选文件 -->
      <section class="step">
        <div class="step-head">
          <span class="step-no">1</span>
          <span class="step-title">选择 Java 文件</span>
          <span class="step-hint">可一次选同一个模块的多个文件</span>
        </div>
        <FilePicker
          :files="hot.files.value"
          :file-error="hot.fileError.value"
          :project-name="hot.project.value?.name ?? ''"
          :module-name="hot.moduleName.value"
          :disabled="hot.locked.value"
          @pick="hot.pick"
          @drop="hot.drop"
          @submit="hot.submit"
          @remove="hot.removeFile"
          @refresh="hot.refreshFile"
        />
      </section>

      <!-- ② 目标节点 -->
      <section class="step" :class="{ dim: !hot.hasFile.value }">
        <div class="step-head">
          <span class="step-no">2</span>
          <span class="step-title">目标节点</span>
          <span v-if="!hot.hasFile.value" class="step-hint">选择文件后自动探测</span>
          <span v-else class="step-hint">勾选要热更的服务器，勾上会自动探测</span>
          <span class="grow" />
          <button type="button" class="btn mini" data-action="reprobe" :disabled="!hot.hasFile.value || hot.locked.value" @click="hot.reprobe()">
            重新探测
          </button>
          <button type="button" class="btn mini" data-action="select-all" :disabled="!hot.hasFile.value || hot.locked.value" @click="hot.selectAll()">
            全选
          </button>
          <button type="button" class="btn mini" data-action="select-none" :disabled="!hot.hasFile.value || hot.locked.value" @click="hot.selectNone()">
            全不选
          </button>
        </div>
        <p v-if="hot.moduleNotice.value !== ''" class="notice">{{ hot.moduleNotice.value }}</p>
        <NodePicker
          :has-file="hot.hasFile.value"
          :servers="hot.boundServers.value"
          :selected-server-ids="hot.selectedServerIds.value"
          :probes="hot.probes.value"
          :nodes="hot.nodes.value"
          :probing="hot.phase.value === 'probing'"
          :disabled="hot.locked.value"
          :process-pattern="hot.module.value?.processPattern ?? ''"
          @toggle-node="hot.toggleNode"
          @toggle-server="hot.toggleServer"
        />
      </section>
    </div>

    <!-- ③ 执行：固定在面板底部并占满剩余高度，日志区在内部滚动，不再撑高整个页面 -->
    <HotExecuteStep
      :stages="hot.stages.value"
      :result="hot.result.value"
      :ledger-saved="hot.ledgerSaved.value"
      :logs="hot.logs.value"
      :class-files="hot.classFiles.value"
      :major-version="hot.majorVersion.value"
      :major-java-version="majorJavaVersion"
      :running="hot.running.value"
      :can-start="hot.canStart.value"
      :can-preview="hot.canPreview.value"
      :can-retry="hot.canRetry.value"
      :selection-text="hot.selectionText.value"
      :dim="!hot.hasFile.value"
      :can-edit="hot.hasFile.value && !hot.locked.value"
      :log-min-height="logMinHeight"
      @run="onPrimary"
      @preview="onPreview"
      @retry="hot.retryUnfinished()"
      @select-first="hot.selectFirstOnly()"
      @copy-logs="onCopyLogs"
      @clear-logs="hot.clearLogs()"
      @log-min-change="onLogMinChange"
    />

    <!-- 生产环境确认框 -->
    <DiffConfirm
      v-if="hot.confirmVisible.value"
      :class-names="confirmClassNames"
      :class-count="confirmClassCount"
      :server-count="confirmServerCount"
      :node-count="confirmNodeCount"
      :compare-server-names="confirmCompareServerNames"
      :diffs="hot.diffs.value"
      :context-lines="DIFF_CONTEXT_LINES"
      @confirm="hot.confirmExecute()"
      @cancel="hot.cancelConfirm()"
    />

    <!-- 「代码差异」预览框：只展示差异，不执行热更新 -->
    <DiffPreviewDialog
      v-if="hot.diffPreviewVisible.value"
      :class-names="previewClassNames"
      :class-count="previewClassCount"
      :server-count="previewServerCount"
      :node-count="previewNodeCount"
      :diffs="hot.diffs.value"
      :context-lines="DIFF_CONTEXT_LINES"
      @close="hot.closeDiffPreview()"
    />

    <Toast :message="toast.message.value" :visible="toast.visible.value" />
  </div>
</template>

<style scoped>
/* 用 grid 分两行：上面步骤区按内容高度占位（上限写 max-content：行高等于内容高，绝不空出一片），
   下面执行区吃掉剩余空间（下限是日志区的最小高度 --log-min，由中间那条分隔条拖动调整）。
   不用 flex 是因为 flex 收缩时两个区会互相挤，谁都不完整。 */
.hot-panel {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  display: grid;
  grid-template-rows: minmax(160px, max-content) minmax(var(--log-min, 280px), 1fr);
  gap: 10px;
}
/* 步骤区：高度就是内容高 —— 内容少就紧凑，内容多了在框内滚动 */
.hot-scroll {
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-right: 2px;
}
/* 引导条：没有服务器 / 没有项目时提示去哪一页添加 */
.guide {
  gap: 12px;
}
/* 模块没绑定的提示 */
.notice {
  color: var(--warn);
  font-size: 12px;
}
</style>
