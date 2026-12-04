<script setup lang="ts">
/**
 * @file 台账里的一条记录：时间、项目与模块、类、class 数、各服务器节点结果、成功率、耗时与本次的差异
 *
 * 归属：台账页组。本组件只负责显示与派发动作，不改数据：
 * 「标记已发布」「复制」「删除记录」都通过事件抛给 LedgerPanel，由它落库。
 * 所有文案来自 src/core/ledger/ 下的纯函数与同目录的 ledger-view.ts，
 * 界面与复制内容用的是同一套格式化结果。
 */
import { ref } from 'vue';
import type { LedgerRecord } from '../../types/config';
import type { RunStatus } from '../../types/run';
import type { LedgerTone } from '../../core/ledger/format';
import { skipReasonText, type LedgerRecordView } from './ledger-view';
import LedgerDiffView from './LedgerDiffView.vue';

/** 组件属性 */
export interface LedgerRecordItemProps {
  /** 记录的展示视图 */
  view: LedgerRecordView;
  /** 本条记录是否被勾选（用于顶部「复制选中」） */
  selected: boolean;
  /** 是否是最后一条（最后一条不画分隔线） */
  last: boolean;
}

const props = defineProps<LedgerRecordItemProps>();

/**
 * 差异区是否展开
 *
 * 默认收起：台账列表里一屏能放下的记录数有限，差异是细节，点开才看。
 */
const diffOpen = ref(false);

/** 动作事件：都带上整条记录，由上层决定怎么改数据 */
const emit = defineEmits<{
  toggleReleased: [record: LedgerRecord];
  toggleSelected: [recordId: string];
  copy: [record: LedgerRecord];
  remove: [record: LedgerRecord];
}>();

/**
 * 状态色调 → main.css 里的文字类名
 * @param tone - 状态色调
 * @returns 类名
 */
const toneClass = (tone: LedgerTone): string => {
  switch (tone) {
    case 'ok':
      return 'ok-text';
    case 'danger':
      return 'danger-text';
    case 'warn':
      return 'warn-text';
    case 'info':
      return 'info-text';
    case 'muted':
      return 'muted';
    case 'faint':
      return 'faint';
  }
};

/**
 * 每个节点后面要补的原因文字
 *
 * 只给「未执行」的节点补：链路用它区分「上传失败，没轮到替换」与「没轮到执行」，
 * 正文里只写灰色的「未执行」会让人以为这台服务器本来就不用管。
 * 失败节点的原因留在 title 里（ Arthas 的报错可能很长，铺在行里会撑开整行）。
 * @param status - 节点状态
 * @param message - 节点结果里的 message
 * @returns 原因文字；不需要补时为空串
 */
const reasonTextOf = (status: RunStatus, message: string): string =>
  status === 'skipped' && message !== '' ? `（${skipReasonText(message)}）` : '';
</script>

<template>
  <div class="rec" :class="{ last: props.last }">
    <!-- 第一行：勾选 + 时间 + 项目/模块，右侧是发布状态与三个动作 -->
    <div class="between">
      <span>
        <label class="check" title="勾选后可点顶部「复制选中」">
          <input
            type="checkbox"
            :checked="props.selected"
            data-role="select-record"
            @change="emit('toggleSelected', props.view.record.id)"
          />
        </label>
        <b>{{ props.view.timeText }}</b>　{{ props.view.record.projectName }} / {{ props.view.record.moduleDir }}
      </span>
      <span class="btn-group">
        <span v-if="props.view.aborted" class="badge info" title="这次运行被中止，没有执行完">已中止</span>
        <span class="badge" :class="props.view.record.released ? '' : 'warn'">
          {{ props.view.record.released ? '已发布' : '未发布' }}
        </span>
        <button
          type="button"
          class="btn mini"
          data-action="toggle-released"
          @click="emit('toggleReleased', props.view.record)"
        >
          {{ props.view.record.released ? '标记未发布' : '标记已发布' }}
        </button>
        <button
          type="button"
          class="btn mini"
          data-action="copy"
          @click="emit('copy', props.view.record)"
        >
          复制
        </button>
        <button
          type="button"
          class="btn mini danger"
          data-action="remove"
          @click="emit('remove', props.view.record)"
        >
          删除记录
        </button>
      </span>
    </div>

    <!-- 第二行：类全名（一次热更多个文件时逐个列出）、class 数、耗时 -->
    <div class="rec-line">
      <code>{{ props.view.record.classNames.join('、') }}</code>
      <span class="muted">{{ props.view.classCountText }}</span>
      <span class="muted">{{ props.view.durationText }}</span>
    </div>

    <!-- 第三行：各服务器的节点结果与成功率 -->
    <div class="rec-line">
      <template v-for="(server, serverIndex) in props.view.servers" :key="server.serverId">
        <span class="rec-server">
          <span class="muted">{{ server.serverLabel }}：</span>
          <template v-for="(node, nodeIndex) in server.nodes" :key="node.pid">
            <span :class="toneClass(node.tone)" :title="node.message">
              {{ node.pid }} {{ node.statusText }}
            </span>
            <span v-if="reasonTextOf(node.status, node.message) !== ''" class="warn-text">
              {{ reasonTextOf(node.status, node.message) }}
            </span>
            <span v-if="nodeIndex < server.nodes.length - 1">，</span>
          </template>
        </span>
        <span v-if="serverIndex < props.view.servers.length - 1" class="sep">|</span>
      </template>
      <span class="grow" />
      <span>{{ props.view.successText }}</span>
    </div>

    <!-- 第四行：本次记下的差异。默认收起，点「查看差异」展开 -->
    <div v-if="props.view.diffClasses.length > 0" class="rec-line">
      <button type="button" class="btn mini" data-action="toggle-diff" @click="diffOpen = !diffOpen">
        {{ diffOpen ? '收起差异' : '查看差异' }}
      </button>
      <span class="mono">
        <span class="ok-text">+{{ props.view.diffAdded }}</span>
        <span class="danger-text">−{{ props.view.diffRemoved }}</span>
      </span>
      <span class="faint">新增 / 删除行</span>
    </div>
    <div v-else class="rec-line">
      <span class="faint">未记录差异（服务器未开启「提交前对比」，或这条是旧记录）</span>
    </div>
    <LedgerDiffView v-if="diffOpen" :classes="props.view.diffClasses" />
  </div>
</template>

<style scoped>
/* main.css 里没有「执行中」的蓝色文字类，这里补一个（变量继承全局的 --info） */
.info-text {
  color: var(--info);
}

/* 一台服务器的节点结果整体成组显示，组与组之间留一点空隙 */
.rec-server {
  white-space: nowrap;
}
</style>
