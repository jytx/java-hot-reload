<script setup lang="ts">
/**
 * @file 台账页（页签 ledger）的根组件：记录列表 + 「仅看未发布」筛选 + 勾选复制 + 标记已发布 / 复制 / 删除记录
 *
 * 归属：台账页组。数据来自 useConfig().ledger（骨架的共享状态，持久化到 dbStorage 的 hr:ledger）。
 * 格式化一律走 src/core/ledger/ 下的纯函数：界面显示与复制到剪贴板的文本用同一套规则；
 * 展示视图（按服务器分组的节点结果、记下的差异）在同目录的 ledger-view.ts。
 *
 * 三条纪律：
 * 1. 改动台账前先想清楚落库顺序——saveLedger 是「先落库再改内存」，落库失败时内存不变，界面不会出现假数据；
 * 2. 删除走二次确认（common/ConfirmDialog），确认前不碰数据；
 * 3. 复制只调用 hot-client 的 copyText，不直接碰 window.utools。
 */
import { computed, ref, watch } from 'vue';
import { useConfig } from '../../composables/useConfig';
import { useToast } from '../../composables/useToast';
import { copyText, isHostAvailable } from '../../services/hot-client';
import {
  filterRecords,
  sortRecordsByTimeDesc,
} from '../../core/ledger/format';
import { formatDeleteConfirm, formatRecordText } from '../../core/ledger/text';
import { buildRecordView, type LedgerRecordView } from './ledger-view';
import type { LedgerRecord } from '../../types/config';
import { createClickGuard, DOUBLE_CLICK_MS } from '../common/click-guard';
import LedgerRecordItem from './LedgerRecordItem.vue';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import Toast from '../common/Toast.vue';

const { ledger, saveLedger } = useConfig();
// 轻提示：解构成顶层绑定，模板里才能自动拆包（useToast 返回的是普通对象，属性不会自动拆）
const { message: toastMessage, visible: toastVisible, show: showToast } = useToast();

/**
 * 默认只看未发布：热更的改动没随正式发布上线时最需要盯的就是这批，
 * 已发布的记录平时不需要占屏（取消勾选就能看到全部）。
 */
const onlyUnreleased = ref(true);

/**
 * 本页标记过「已发布」的记录 id：它们仍留在列表里
 *
 * 否则标记后这一行立刻消失、下一行上移到同一位置，用户连点两下就会把下一条也标成已发布，
 * 那条记录就悄悄离开未发布清单了（热更没上线的改动被漏掉）。
 */
const stickyReleasedIds = ref<string[]>([]);

/**
 * 「标记已发布」的点击守卫：这一行标记后仍留在原位，双击的第二下落在同一条上，
 * 不拦就会把刚标成已发布的记录又改回未发布。
 */
const releaseGuard = createClickGuard(DOUBLE_CLICK_MS);

/** 待删除的记录；null 表示当前没有待确认的删除 */
const pendingDelete = ref<LedgerRecord | null>(null);

/** 已勾选记录 id：只用于本次页面的「复制选中」，不落库 */
const selectedIds = ref<string[]>([]);

/** 全部记录（时间倒序，新的在前） */
const sortedRecords = computed<LedgerRecord[]>(() => sortRecordsByTimeDesc(ledger.value));

/** 按「仅看未发布」筛选后的记录 */
const visibleRecords = computed<LedgerRecord[]>(() =>
  filterRecords(sortedRecords.value, onlyUnreleased.value, stickyReleasedIds.value),
);

/** 界面上要渲染的记录视图 */
const recordViews = computed<LedgerRecordView[]>(() => visibleRecords.value.map(buildRecordView));

/** 当前可见且被勾选的记录：复制顺序与列表一致 */
const selectedRecords = computed<LedgerRecord[]>(() =>
  visibleRecords.value.filter((record) => selectedIds.value.includes(record.id)),
);

/** 记录总数 */
const totalCount = computed<number>(() => ledger.value.length);

/** 未发布的记录数（不受筛选影响，是台账整体的状态） */
const unreleasedCount = computed<number>(() => ledger.value.filter((record) => !record.released).length);

/** 待删除记录的确认说明；没有待删除记录时为空串 */
const deleteMessage = computed<string>(() => {
  const record = pendingDelete.value;
  if (record === null) return '';
  return formatDeleteConfirm(record);
});

/** 空态文案：一条记录都没有与「只有已发布的记录」是两回事 */
const emptyText = computed<string>(() => {
  if (totalCount.value === 0) return '还没有热更新记录';
  return onlyUnreleased.value ? '没有未发布的热更新记录' : '还没有热更新记录';
});

// 筛选条件一变，保留列表的约定就失效了：清掉，重新按「仅看未发布」显示
watch(onlyUnreleased, (): void => {
  stickyReleasedIds.value = [];
  selectedIds.value = [];
});

/**
 * 落库并提示结果：落库失败时把原因写进轻提示，不让异常冒到事件处理里
 * @param next - 要落库的台账
 * @param okText - 成功时的提示文案
 */
const persistLedger = (next: readonly LedgerRecord[], okText: string): void => {
  // 宿主不可用时 dbStorage 的写入会被可选链静默跳过（不抛错），这时不能谎报保存成功
  if (!isHostAvailable()) {
    showToast('保存失败：宿主环境不可用');
    return;
  }
  try {
    saveLedger(next);
    showToast(okText);
  } catch (error) {
    showToast(`保存失败：${error instanceof Error ? error.message : String(error)}`);
  }
};

/**
 * 标记动作的提示文案
 * @param willBeReleased - 这次是不是标记为已发布
 * @param staysVisible - 标记后这一行是不是仍留在列表里
 * @returns 提示文案
 */
const toggleToastText = (willBeReleased: boolean, staysVisible: boolean): string => {
  if (!willBeReleased) return '已取消「已发布」标记';
  return staysVisible ? '已标记为已发布（该记录仍留在列表里）' : '已标记为已发布';
};

/**
 * 标记已发布 / 取消标记：只改这一条的 released，其余记录原样保留
 * @param record - 要改的记录
 */
const toggleReleased = (record: LedgerRecord): void => {
  if (releaseGuard.hit(record.id, Date.now())) return;
  const willBeReleased = !record.released;
  const next = ledger.value.map((item) => (item.id === record.id ? { ...item, released: willBeReleased } : item));
  // 刚标成已发布的记录留在列表里（行不移动，连点两下也只会点到同一条）
  stickyReleasedIds.value = willBeReleased
    ? [...stickyReleasedIds.value, record.id]
    : stickyReleasedIds.value.filter((id) => id !== record.id);
  persistLedger(next, toggleToastText(willBeReleased, willBeReleased && onlyUnreleased.value));
};

/**
 * 复制一条记录的可读文本
 * @param record - 要复制的记录
 */
const copyRecord = (record: LedgerRecord): void => {
  if (!isHostAvailable()) {
    showToast('复制失败：宿主环境不可用');
    return;
  }
  copyText(formatRecordText(record));
  showToast('已复制这条记录');
};

/**
 * 切换一条记录的勾选状态
 * @param recordId - 记录 id
 */
const toggleSelected = (recordId: string): void => {
  selectedIds.value = selectedIds.value.includes(recordId)
    ? selectedIds.value.filter((id) => id !== recordId)
    : [...selectedIds.value, recordId];
};

/** 复制当前勾选的记录：顺序与列表一致，多条之间用空行分隔 */
const copySelected = (): void => {
  if (!isHostAvailable()) {
    showToast('复制失败：宿主环境不可用');
    return;
  }
  if (selectedRecords.value.length === 0) {
    showToast('请先勾选要复制的记录');
    return;
  }
  copyText(selectedRecords.value.map(formatRecordText).join('\n\n'));
  showToast(`已复制选中记录（${selectedRecords.value.length} 条）`);
};

/**
 * 删除：先记下要删的记录，等确认框确认后才落库
 * @param record - 要删除的记录
 */
const askDelete = (record: LedgerRecord): void => {
  pendingDelete.value = record;
};

/** 确认删除：落库并清掉待确认状态 */
const confirmDelete = (): void => {
  const target = pendingDelete.value;
  if (target === null) return;
  persistLedger(
    ledger.value.filter((item) => item.id !== target.id),
    '已删除该条记录',
  );
  selectedIds.value = selectedIds.value.filter((id) => id !== target.id);
  pendingDelete.value = null;
};

/** 取消删除：不动数据 */
const cancelDelete = (): void => {
  pendingDelete.value = null;
};
</script>

<template>
  <div class="panel">
    <!-- 顶部一行：统计、筛选与复制选中 -->
    <div class="between">
      <span class="muted">共 {{ totalCount }} 条，其中未发布 {{ unreleasedCount }} 条</span>
      <span class="btn-group">
        <label class="check">
          <input type="checkbox" v-model="onlyUnreleased" data-role="only-unreleased" />
          仅看未发布
        </label>
        <button
          type="button"
          class="btn mini"
          data-action="copy-selected"
          :disabled="selectedRecords.length === 0"
          @click="copySelected"
        >
          复制选中
        </button>
      </span>
    </div>

    <div v-if="recordViews.length > 0" class="card ledger">
      <LedgerRecordItem
        v-for="(view, index) in recordViews"
        :key="view.record.id"
        :view="view"
        :selected="selectedIds.includes(view.record.id)"
        :last="index === recordViews.length - 1"
        @toggle-released="toggleReleased"
        @toggle-selected="toggleSelected"
        @copy="copyRecord"
        @remove="askDelete"
      />
    </div>
    <p v-else class="empty">{{ emptyText }}</p>

    <ConfirmDialog
      v-if="pendingDelete !== null"
      title="删除记录"
      :message="deleteMessage"
      confirm-text="删除"
      cancel-text="取消"
      danger
      @confirm="confirmDelete"
      @cancel="cancelDelete"
    />
    <Toast :message="toastMessage" :visible="toastVisible" />
  </div>
</template>
