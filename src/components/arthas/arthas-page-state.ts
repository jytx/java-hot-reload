/**
 * @file Arthas 页「进行中」的状态与动作（模块级）：下载与推送是否在跑、进度、推送结果
 *
 * 页签切换会卸载重建本页组件，组件内的状态会丢；而下载与推送在宿主那边不会停——
 * 切走再回来，按钮得还是「下载中…」、进度条还在走、推送结果还在。
 * 所以这几样放模块级：进度事件的订阅也放这里（页根与下载区挂载时确保已订阅，幂等，卸载不退订），
 * 下载与推送的开始、结束由这里落定，与发起它的组件是否还挂着无关。
 * 各区的勾选、探测状态另有去处：arthas-selection.ts、arthas-probe.ts。
 */
import { ref, type Ref } from 'vue';
import type { PushResult } from '../../types/host';
import type { DownloadEvent } from '../../types/run';
import { onDownloadProgress } from '../../services/hot-client';
import { progressView, type ProgressView } from './arthas-format';

/** 下载区的进行中状态 */
export interface ArthasDownloadState {
  /** 正在下载 */
  readonly running: Ref<boolean>;
  /** 下载进度；没有进度时为 null */
  readonly progress: Ref<ProgressView | null>;
  /** 下载失败的原因；没有则 null */
  readonly error: Ref<string | null>;
  /** 下载成功的次数：页根盯着它刷新本地包库（发起下载的组件卸载了这里也会加） */
  readonly completedCount: Ref<number>;
}

/** 推送区的进行中状态 */
export interface ArthasPushState {
  /** 正在推送 */
  readonly running: Ref<boolean>;
  /** 各服务器的推送进度：serverId → 进度 */
  readonly progress: Ref<Record<string, ProgressView>>;
  /** 推送结果（每台一条） */
  readonly results: Ref<PushResult[]>;
}

/** Arthas 页进行中的状态 */
export interface ArthasPageState {
  readonly download: ArthasDownloadState;
  readonly push: ArthasPushState;
}

// ---- 模块级状态：任何组件拿到的都是同一份 ----

const state: ArthasPageState = {
  download: {
    running: ref(false),
    progress: ref(null),
    error: ref(null),
    completedCount: ref(0),
  },
  push: {
    running: ref(false),
    progress: ref({}),
    results: ref([]),
  },
};

/**
 * 把一条进度事件写进状态：本机下载的记到下载区，推送到服务器的记到推送区
 * @param event - hr:download 事件（与 public/host/event-bridge.js 的 emitDownload 同形）
 */
export const applyProgressEvent = (event: DownloadEvent): void => {
  if (event.stage === 'download') {
    state.download.progress.value = progressView(event.received, event.total);
    if (event.error !== null) state.download.error.value = event.error;
    return;
  }
  if (event.serverId === null) return;
  state.push.progress.value = {
    ...state.push.progress.value,
    [event.serverId]: progressView(event.received, event.total),
  };
};

/** 进度事件的退订函数；订阅跟模块级状态走，只在测试隔离时退订 */
let unsubscribe: (() => void) | null = null;

/** 确保已订阅进度事件（幂等）：组件卸载时不退订，人不在本页时进度也不丢 */
export const ensureProgressSubscribed = (): void => {
  if (unsubscribe === null) unsubscribe = onDownloadProgress(applyProgressEvent);
};

/** 下载开始：清掉上一轮的错误与进度，标成进行中 */
export const beginDownload = (): void => {
  state.download.running.value = true;
  state.download.progress.value = null;
  state.download.error.value = null;
};

/**
 * 下载结束：成功时计一次完成，失败时记原因
 * @param error - 失败原因；成功时为 null
 */
export const finishDownload = (error: string | null): void => {
  state.download.running.value = false;
  if (error === null) {
    state.download.completedCount.value += 1;
    return;
  }
  state.download.error.value = error;
};

/** 推送开始：清掉上一轮的结果与进度，标成进行中 */
export const beginPush = (): void => {
  state.push.running.value = true;
  state.push.progress.value = {};
  state.push.results.value = [];
};

/**
 * 推送结束：把每台服务器的结果写进去；整条链路抛异常时没有逐台结果，保持为空
 * @param results - 每台服务器的结果；链路异常时为 null
 */
export const finishPush = (results: readonly PushResult[] | null): void => {
  state.push.running.value = false;
  if (results !== null) state.push.results.value = [...results];
};

/** 清掉推送结果：换了一个要推送的包，上一轮的结果徽标就对不上了 */
export const clearPushResults = (): void => {
  state.push.results.value = [];
};

/**
 * 取 Arthas 页进行中的状态（任何组件拿到的都是同一份）
 * @returns 状态
 */
export const useArthasPageState = (): ArthasPageState => state;

/** 清空进行中的状态并退订进度事件：测试之间隔离用 */
export const resetArthasPageState = (): void => {
  if (unsubscribe !== null) unsubscribe();
  unsubscribe = null;
  state.download.running.value = false;
  state.download.progress.value = null;
  state.download.error.value = null;
  state.download.completedCount.value = 0;
  state.push.running.value = false;
  state.push.progress.value = {};
  state.push.results.value = [];
};
