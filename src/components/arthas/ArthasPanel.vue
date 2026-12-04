<script setup lang="ts">
/**
 * @file Arthas 页（页签 arthas）的根组件：下载 → 本地包库 → 推送安装
 *
 * 页面分三块（布局图 §5.5）：下载（ArthasDownloadSection）、本地包库（ArthasPackagesSection）、
 * 推送并安装（ArthasPushSection）。根组件负责跨块共享的状态：本地包库、选中的包版本、官方版本列表；
 * 下载与推送是否在跑、进度、推送结果在 arthas-page-state.ts（模块级），探测结果在 arthas-probe.ts，
 * 服务器勾选状态在 arthas-selection.ts。
 *
 * 两处安全约束：
 * 1. 勾选状态放在模块级：页签切换会卸载重建本页组件，组件内的状态会丢——用户手动取消勾选的
 *    服务器不能因为切走再回来就被重新勾上（下载、推送这类「宿主那边还在跑」的状态同理）；
 * 2. 推送目标里有开了「提交前对比」的服务器时先弹确认框：环境标记是自由文本、判不出哪台是生产，
 *    这个开关是用户自己标出来的「要紧的机器」，推之前问一句。
 *
 * 由服务器页的「安装」入口跳转进来时，从 useNav().params.preselectServerIds 读出要预选的服务器并只勾选它们。
 */
import { computed, onMounted, ref, watch } from 'vue';
import type { LocalPackage } from '../../types/host';
import type { ServerConfig } from '../../types/config';
import { useConfig } from '../../composables/useConfig';
import { useNav } from '../../composables/useNav';
import { useToast } from '../../composables/useToast';
import { listLocalPackages, openDataDir, pushArthas } from '../../services/hot-client';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import Toast from '../common/Toast.vue';
import ArthasDownloadSection from './ArthasDownloadSection.vue';
import ArthasPackagesSection from './ArthasPackagesSection.vue';
import ArthasPushSection from './ArthasPushSection.vue';
import { useArthasProbe } from './arthas-probe';
import { useArthasSelection } from './arthas-selection';
import {
  beginPush,
  clearPushResults,
  ensureProgressSubscribed,
  finishPush,
  useArthasPageState,
} from './arthas-page-state';
import {
  bootJarMismatchNotice,
  failedPushText,
  planPush,
  pushSummaryText,
  sortPackages,
  suggestDefaultVersion,
  summarizePush,
  type ServerPushPlan,
} from './arthas-format';

const { servers } = useConfig();
const nav = useNav();
const toast = useToast();
// 模板里只能用顶层 ref（模板不会自动解包对象里的 ref），所以把状态单独取出来
const { message: toastMessage, visible: toastVisible } = toast;
const { selectedServerIds } = useArthasSelection();
const { probing, states: serverStates, probeServers } = useArthasProbe();
// 下载与推送的进行中状态在模块级（arthas-page-state.ts），切走再回来不丢
const { download, push } = useArthasPageState();

/** 本地包库 */
const packages = ref<LocalPackage[]>([]);
/** 读取包库失败的原因 */
const packagesError = ref<string | null>(null);
/** 选中的包版本（要推送的版本） */
const selectedPackageVersion = ref('');
/** 官方版本列表（下载区拿到后交给这里，用来算与 boot 大版本一致的默认版本） */
const officialVersions = ref<string[]>([]);
/** 推送失败的原因（整条链路抛异常，或还没选包、没勾服务器） */
const pushError = ref<string | null>(null);
/** 推送完成后要提醒的事（库装上了但 boot jar 大版本对不上）；没有则 null */
const pushNotice = ref<string | null>(null);
/** 等待生产环境确认的推送目标；null 表示没有待确认的推送 */
const pendingPush = ref<ServerConfig[] | null>(null);

/**
 * 重新读本地包库
 * @returns 读完结束
 */
const refreshPackages = async (): Promise<void> => {
  try {
    const list = await listLocalPackages();
    packages.value = [...list];
    packagesError.value = null;
    if (selectedPackageVersion.value === '') {
      const newest = sortPackages(list)[0];
      if (newest !== undefined) selectedPackageVersion.value = newest.version;
    }
  } catch (err) {
    packagesError.value = err instanceof Error ? err.message : String(err);
  }
};

/** 每台服务器推送时会采取的动作 */
const plans = computed<ServerPushPlan[]>(() => planPush(serverStates.value, selectedPackageVersion.value));

/**
 * 建议的下载版本：与 boot jar 的大版本一致，并优先沿用服务器上已装的版本（方案 §6）。
 * 有服务器但还没探测成功时先不给建议——按「未知大版本」选会选到另一个大版本的包
 */
const suggestedVersion = computed<string>(() => {
  const version = suggestDefaultVersion(serverStates.value, officialVersions.value);
  if (version !== null) return version;
  if (serverStates.value.length > 0) return '';
  // 没有服务器可参照：给官方列表里最新的一个
  return officialVersions.value[0] ?? '';
});

/**
 * 勾选/取消勾选一台服务器
 * @param serverId - 服务器 id
 */
const toggleServer = (serverId: string): void => {
  useArthasSelection().toggle(serverId);
};

/**
 * 选中本地包库里的一个包
 * @param version - 包版本
 */
const selectPackage = (version: string): void => {
  selectedPackageVersion.value = version;
  // 换了一个要推送的包，上一轮「已安装 / 已跳过」的结果说的是另一个版本，不能留着
  clearPushResults();
};

/**
 * 把完整包推送到给定的服务器并安装
 * @param targets - 目标服务器
 * @returns 推送结束
 */
const doPush = async (targets: readonly ServerConfig[]): Promise<void> => {
  pushError.value = null;
  pushNotice.value = null;
  beginPush();
  try {
    const results = await pushArthas(selectedPackageVersion.value, [...targets]);
    finishPush(results);
    // 装完强制重新探测：已装版本变了，「将跳过」这类提示要跟着更新
    await probeServers(true);
    // 逐台结果可能混着成功与失败：只有全部成功（或只是跳过）才说「完成」，
    // 有失败时要说清楚几台失败，不能一概说「推送安装完成」
    const summary = summarizePush(results);
    if (summary.failed > 0) {
      pushError.value = failedPushText(summary);
    }
    // 库装上了不等于能用了：推送不会覆盖已存在的 boot jar（多个节点共用），
    // boot jar 与库不是同一个大版本时热更新照样失败，这件事要在推送结束时说出来
    const mismatch = bootJarMismatchNotice(serverStates.value, selectedPackageVersion.value, results);
    pushNotice.value = mismatch;
    if (summary.failed > 0) {
      toast.show(pushSummaryText(summary));
    } else if (mismatch !== null) {
      toast.show('推送完成，但 boot jar 大版本不匹配，热更新仍会失败');
    } else {
      toast.show(pushSummaryText(summary));
    }
  } catch (err) {
    finishPush(null);
    pushError.value = err instanceof Error ? err.message : String(err);
  }
};

/**
 * 点「推送并安装」：目标里有开了「提交前对比」的服务器时先弹确认框
 */
const startPush = (): void => {
  if (selectedPackageVersion.value === '') {
    pushError.value = '先在本地包库里选一个要推送的包';
    return;
  }
  const targets = servers.value.filter((server) => selectedServerIds.value.includes(server.id));
  if (targets.length === 0) {
    pushError.value = '至少勾选一台服务器';
    return;
  }
  const compareCount = targets.filter((server) => server.compareBeforeApply).length;
  if (compareCount > 0) {
    pendingPush.value = [...targets];
    return;
  }
  void doPush(targets);
};

/** 确认推送 */
const confirmPush = (): void => {
  const targets = pendingPush.value ?? [];
  pendingPush.value = null;
  void doPush(targets);
};

/** 取消推送 */
const cancelPush = (): void => {
  pendingPush.value = null;
};

/** 推送前的确认框说明文字 */
const pushConfirmMessage = computed<string>(() => {
  const targets = pendingPush.value ?? [];
  const compare = targets.filter((server) => server.compareBeforeApply);
  const names = compare.map((server) => server.name).join('、');
  return `将把 Arthas ${selectedPackageVersion.value} 推送到 ${targets.length} 台服务器` +
    `（其中 ${compare.length} 台在服务器配置里开了「提交前对比」：${names}）。` +
    '装的是登录用户家目录下的诊断用库，不影响正在运行的业务进程，服务器上已有的 boot jar 也不会被覆盖。确认继续？';
});

// 下载成功一次就重读一次本地包库：盯着模块级状态里的完成次数，
// 发起下载的下载区被卸载了（切走了页签）这里回到本页时也照样能补上
watch(download.completedCount, () => {
  void refreshPackages();
  toast.show('下载完成，已加入本地包库');
});

/**
 * 下载区拿到官方版本列表：交给它算与 boot 大版本一致的默认版本
 * @param versions - 版本列表（从新到旧）
 */
const onVersionsLoaded = (versions: readonly string[]): void => {
  officialVersions.value = [...versions];
};

// 服务器页「安装」入口跳转过来时带着要预选的服务器：只勾选它们；
// 没有预选时不动用户已有的勾选（状态在模块级，见 arthas-selection.ts）
watch(
  () => nav.params.value.preselectServerIds,
  (next) => {
    useArthasSelection().apply(
      servers.value.map((server) => server.id),
      next === undefined ? [] : [...next],
    );
  },
  { immediate: true },
);

onMounted(() => {
  // 进度事件订阅幂等且不随组件卸载退订（状态在模块级，见 arthas-page-state.ts）
  ensureProgressSubscribed();
  void refreshPackages();
  // 探测各机器已装的版本：它只影响推送区那几行的显示，不阻塞首屏渲染
  void probeServers(false);
});
</script>

<template>
  <div class="panel">
    <form class="card arthas-card" @submit.prevent>
      <ArthasDownloadSection
        :suggested-version="suggestedVersion"
        @versions-loaded="onVersionsLoaded"
      />
      <ArthasPackagesSection
        :packages="packages"
        :selected="selectedPackageVersion"
        :error="packagesError"
        @select="selectPackage"
      />
      <ArthasPushSection
        :plans="plans"
        :package-version="selectedPackageVersion"
        :selected-server-ids="selectedServerIds"
        :results="push.results.value"
        :progress="push.progress.value"
        :pushing="push.running.value"
        :probing="probing"
        :error="pushError"
        :notice="pushNotice"
        @toggle="toggleServer"
        @push="startPush"
        @reprobe="probeServers(true)"
      />
      <div class="between arthas-actions">
        <span class="muted">版本跟 boot jar 的大版本走，并与应用用户已装版本保持一致</span>
        <span class="btn-group">
          <button id="arthas-open-dir" class="btn" type="button" @click="openDataDir">打开目录</button>
          <button
            id="arthas-push"
            class="btn primary"
            type="button"
            :disabled="push.running.value"
            @click="startPush"
          >
            {{ push.running.value ? '推送中…' : '推送并安装' }}
          </button>
        </span>
      </div>
    </form>

    <!-- 推送到生产环境前先确认：本页没有热更新页那样的差异预览框 -->
    <ConfirmDialog
      v-if="pendingPush !== null"
      title="推送 Arthas 到服务器"
      :message="pushConfirmMessage"
      confirm-text="继续推送"
      cancel-text="取消"
      :danger="false"
      @confirm="confirmPush"
      @cancel="cancelPush"
    />
    <Toast :message="toastMessage" :visible="toastVisible" />
  </div>
</template>

<style scoped>
/* 三块之间的间距由 .fsection 自带的 margin-top 负责，这里只调整页面底部的按钮行 */
.arthas-actions {
  margin-top: 2px;
}
</style>
