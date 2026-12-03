<script setup lang="ts">
/**
 * @file Arthas 页的「下载」区：版本（可手填）、镜像、代理、下载按钮与进度条
 *
 * 版本下拉来自官方版本接口（services.listArthasVersions），过滤与排序在 src/core/arthas-versions.ts；
 * 也可以直接手填版本号（接口拿不到时还能用）。
 * 是否在下载、进度、失败原因不在本组件里，而在 arthas-page-state.ts 的模块级状态：
 * 页签切换会卸载本组件，下载却还在宿主那边跑，状态放组件里切回来就丢。
 */
import { onMounted, ref, watch } from 'vue';
import type { ArthasMirror } from '../../types/run';
import { downloadArthas, listArthasVersions } from '../../services/hot-client';
import { isValidVersion, normalizeVersions } from '../../core/arthas-versions';
import { MIRROR_OPTIONS } from './arthas-format';
import { beginDownload, ensureProgressSubscribed, finishDownload, useArthasPageState } from './arthas-page-state';

/** 组件的属性 */
export interface DownloadSectionProps {
  /** 建议的版本：与服务器 boot jar 的大版本一致；空串表示还没有建议 */
  suggestedVersion: string;
}

const props = defineProps<DownloadSectionProps>();

const emit = defineEmits<{
  /** 版本列表拿到后交给页根：页根要用它算「与 boot 大版本一致」的默认版本 */
  (event: 'versions-loaded', versions: readonly string[]): void;
}>();

const { download } = useArthasPageState();

/** 官方版本接口返回的版本（已过滤排序，从新到旧） */
const versions = ref<string[]>([]);
/** 当前版本：可以是下拉里的版本，也可以是手填的 */
const version = ref('');
/** 正在拉版本列表 */
const loadingVersions = ref(false);
/** 拉版本列表失败的原因 */
const versionsError = ref<string | null>(null);
/** 下载镜像 */
const mirror = ref<ArthasMirror>('aliyun');
/** 是否走代理 */
const useProxy = ref(true);
/** 代理地址 */
const proxy = ref('http://127.0.0.1:7890');
/** 用户是否自己改过版本：改过之后就不再用建议版本覆盖 */
const versionTouched = ref(false);

// 建议版本是探测完服务器才拿得到的，比版本列表晚到：这时补上（用户没改过版本才补）
watch(
  () => props.suggestedVersion,
  (next) => {
    if (next !== '' && !versionTouched.value) version.value = next;
  },
);

/** 要传给宿主的代理地址：不用代理时传 null */
const proxyAddress = (): string | null => {
  if (!useProxy.value) return null;
  const address = proxy.value.trim();
  return address === '' ? null : address;
};

/**
 * 版本输入框的默认值：页根给的建议版本（与服务器 boot jar 的大版本一致）。
 * 没有建议时留空，等页根探测完服务器再补——不能自己取「列表里最大的一个」，
 * 那可能是另一个大版本的包（3.x 的 boot 只认 3.x 的库）
 * @returns 默认版本；没有建议时返回空串
 */
const defaultVersion = (): string => props.suggestedVersion;

/**
 * 拉取官方版本列表
 * @returns 拉取结束后（成功或失败）resolve
 */
const loadVersions = async (): Promise<void> => {
  loadingVersions.value = true;
  versionsError.value = null;
  try {
    const result = await listArthasVersions(proxyAddress());
    if (!result.ok) {
      versions.value = [];
      versionsError.value = result.error ?? '获取版本列表失败';
      return;
    }
    versions.value = normalizeVersions(result.versions, 'desc');
    // 把列表交给页根：页根要拿它算与 boot 大版本一致的默认版本（方案 §6）
    emit('versions-loaded', versions.value);
    if (version.value.trim() === '') version.value = defaultVersion();
  } catch (err) {
    versions.value = [];
    versionsError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loadingVersions.value = false;
  }
};

/**
 * 下载完整包：开始与结束都记在模块级状态里，本组件卸载了也会落定；
 * 下载成功后页根盯着状态里的完成次数刷新本地包库
 * @returns 下载结束后 resolve
 */
const startDownload = async (): Promise<void> => {
  const target = version.value.trim();
  if (!isValidVersion(target)) {
    download.error.value = '版本号格式不对，应为 x.y.z（例如 3.7.3）';
    return;
  }
  if (useProxy.value && proxy.value.trim() === '') {
    download.error.value = '用了代理就要填代理地址';
    return;
  }
  beginDownload();
  try {
    const result = await downloadArthas(target, mirror.value, proxyAddress());
    finishDownload(result.ok ? null : (result.error ?? '下载失败'));
  } catch (err) {
    finishDownload(err instanceof Error ? err.message : String(err));
  }
};

onMounted(() => {
  // 订阅幂等：单独挂载本区（或页根先挂载过）都能收到进度
  ensureProgressSubscribed();
  void loadVersions();
});
</script>

<template>
  <fieldset class="fsection">
    <legend>下载</legend>
    <div class="fgrid">
      <label class="field">
        <span class="arthas-label">版本</span>
        <input
          id="arthas-version"
          class="inp"
          list="arthas-version-options"
          v-model="version"
          placeholder="3.7.3"
          @input="versionTouched = true"
        />
        <datalist id="arthas-version-options">
          <option v-for="item in versions" :key="item" :value="item" />
        </datalist>
        <button class="btn" type="button" :disabled="loadingVersions" @click="loadVersions">
          {{ loadingVersions ? '获取中…' : '获取版本列表' }}
        </button>
      </label>
      <label class="field">
        <span class="arthas-label">镜像</span>
        <select id="arthas-mirror" class="inp" v-model="mirror">
          <option v-for="item in MIRROR_OPTIONS" :key="item.value" :value="item.value">
            {{ item.label }}
          </option>
        </select>
        <button id="arthas-download" class="btn primary" type="button" :disabled="download.running.value" @click="startDownload">
          {{ download.running.value ? '下载中…' : '下载' }}
        </button>
      </label>
    </div>

    <div class="between arthas-proxy-row">
      <label class="check"><input id="arthas-use-proxy" type="checkbox" v-model="useProxy" />使用代理</label>
      <input
        id="arthas-proxy"
        class="inp arthas-proxy-input"
        v-model="proxy"
        :disabled="!useProxy"
        placeholder="http://127.0.0.1:7890"
      />
      <span class="muted">失败时自动换镜像：阿里云 → Maven Central → GitHub Releases</span>
    </div>

    <p v-if="versionsError" class="form-errors">版本列表：{{ versionsError }}</p>
    <p v-if="download.error.value" class="form-errors">{{ download.error.value }}</p>

    <div v-if="download.progress.value" class="progress-line arthas-progress">
      <span class="muted">进度</span>
      <span class="progress"><i :style="{ width: `${download.progress.value.percent}%` }" /></span>
      <span class="muted">{{ download.progress.value.percent }}%　{{ download.progress.value.sizeText }}</span>
    </div>
  </fieldset>
</template>

<style scoped>
/* 标签固定宽度，两行的「版本」「镜像」才对齐 */
.arthas-label {
  width: 34px;
  flex-shrink: 0;
  text-align: right;
}

/* 版本是可手填的输入框，官方版本在 datalist 里：给个与 .select 一样的下拉箭头 */
#arthas-version {
  padding-right: 24px;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%2357606a'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
}

/* 代理地址固定宽度，右边的说明文字才能占满剩余空间 */
.arthas-proxy-row {
  margin-top: 8px;
}

.arthas-proxy-input {
  width: 220px;
  flex: 0 0 220px;
}

/* 进度条与上面的行之间留白 */
.arthas-progress {
  margin-top: 10px;
}
</style>
