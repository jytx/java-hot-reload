<script setup lang="ts">
/**
 * @file 热更新页（页签 hot）的根组件：三个步骤 + 执行日志 + 生产环境确认框
 *
 * 交互主线是「选文件（可一次选同一个模块的多个）→ 其余自动带出 → 点一次完成」，页面分三步：
 * ① 选文件（拖拽 / 点击选择 / 粘贴路径后回车，都是追加进列表）；② 目标节点（选完文件自动探测）；
 * ③ 执行（拦截 → 编译上传 → 生产环境确认 → 逐节点替换），见 HotExecuteStep。
 * 未选文件时 ②③ 两区置灰；没有服务器或没有项目时给出到对应页添加的引导。
 *
 * 组件只负责展示与派发：状态与动作全在 useHotRun（src/composables/useHotRun.ts）里。
 */
import { computed, onMounted } from 'vue';
import { useConfig } from '../../composables/useConfig';
import { useNav } from '../../composables/useNav';
import { useToast } from '../../composables/useToast';
import { useHotRun } from '../../composables/useHotRun';
import { copyText } from '../../services/hot-client';
import { javaVersionOfClassMajor } from '../../core/java-version';
import { DIFF_CONTEXT_LINES } from '../../core/diff-view';
import { createClickGuard, DOUBLE_CLICK_MS } from '../common/click-guard';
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
 */
const onPrimary = (): void => {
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
  <div class="panel hot-panel">
    <!-- 上方步骤区独立滚动，把有限的窗口高度优先留给底部执行日志 -->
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
          :probes="hot.probes.value"
          :nodes="hot.nodes.value"
          :servers="config.servers.value"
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
      @run="onPrimary"
      @preview="onPreview"
      @retry="hot.retryUnfinished()"
      @select-first="hot.selectFirstOnly()"
      @copy-logs="onCopyLogs"
      @clear-logs="hot.clearLogs()"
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
/* 面板占满内容区但允许收缩：上方步骤过多时由 hot-scroll 内部滚动，不能把日志顶出视口 */
.hot-panel {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}
/* 步骤区：内容多了自己内部滚动；最多占面板高度的 45%，
   剩下的留给执行区 —— 日志区再大也不能把上面的步骤整块压没 */
.hot-scroll {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 45%;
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
