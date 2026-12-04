/**
 * @file Arthas 页的展示与推导（纯函数）：尺寸/日期/进度的格式化、推送计划、默认勾选
 *
 * 放在页签自己的目录下（实施约定 §4）：这些函数只服务于 Arthas 页，不跨页共用，
 * 所以不放进 src/core/。跨页共用或与页签无关的版本号处理在 src/core/arthas-versions.ts。
 *
 * 全部是纯函数：不改入参、不碰全局状态，行为都能用单测钉住。
 */
import type { LocalPackage, PushResult } from '../../types/host';
import type { ArthasMirror } from '../../types/run';
import { filterVersions, majorVersionOf, pickDefaultVersion, sortVersions } from '../../core/arthas-versions';

/** 下载镜像选项（阿里云 → Maven Central → GitHub Releases，失败自动换下一个，实施约定 §5.7） */
export interface MirrorOption {
  readonly value: ArthasMirror;
  readonly label: string;
}

/** 界面上的镜像下拉 */
export const MIRROR_OPTIONS: readonly MirrorOption[] = [
  { value: 'aliyun', label: '阿里云' },
  { value: 'center', label: 'Maven Central' },
  { value: 'github', label: 'GitHub Releases' },
];

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

/**
 * 字节数格式化成「18.9 MB」
 * @param bytes - 字节数
 * @returns 格式化后的文本
 */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= BYTES_PER_MB) return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
  if (bytes >= BYTES_PER_KB) return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
};

/**
 * 下载进度里的尺寸文本：单位只写一次，如「11.7 / 18.9 MB」
 * @param received - 已收到的字节数
 * @param total - 总字节数；为 0 表示服务端没给 Content-Length，不知道总大小
 * @returns 尺寸文本
 */
export const formatProgressSize = (received: number, total: number): string => {
  if (total >= BYTES_PER_MB) {
    return `${(received / BYTES_PER_MB).toFixed(1)} / ${(total / BYTES_PER_MB).toFixed(1)} MB`;
  }
  if (total >= BYTES_PER_KB) {
    return `${(received / BYTES_PER_KB).toFixed(1)} / ${(total / BYTES_PER_KB).toFixed(1)} KB`;
  }
  if (total > 0) return `${Math.round(received)} / ${Math.round(total)} B`;
  // 总大小未知：写「已下载多少」，不写「x / 0 B」这种反直觉的文案
  return `${formatBytes(received)} / 总大小未知`;
};

/**
 * 下载日期格式化成「12-02」
 * @param timestamp - 毫秒时间戳；未知时为 null
 * @returns 日期文本；时间戳未知时返回「未知」
 */
export const formatDate = (timestamp: number | null): string => {
  if (timestamp === null || !Number.isFinite(timestamp)) return '未知';
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
};

/**
 * 完整包的文件名：arthas-packaging-<版本>-bin.zip
 * @param version - 版本号
 * @returns 文件名
 */
export const packageFileName = (version: string): string => `arthas-packaging-${version}-bin.zip`;

/** 进度条的展示数据 */
export interface ProgressView {
  /** 填充比例（0 到 1） */
  readonly ratio: number;
  /** 百分比整数（0 到 100） */
  readonly percent: number;
  /** 「11.7 / 18.9 MB」 */
  readonly sizeText: string;
}

/**
 * 把 hr:download 事件里的字节数换算成进度条的展示数据
 * @param received - 已收到的字节数
 * @param total - 总字节数；为 0 表示服务端没给 Content-Length，比例算不出来
 * @returns 进度展示数据
 */
export const progressView = (received: number, total: number): ProgressView => {
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  const safeReceived = Number.isFinite(received) && received > 0 ? received : 0;
  const ratio = safeTotal > 0 ? Math.min(1, safeReceived / safeTotal) : 0;
  return {
    ratio,
    percent: Math.round(ratio * 100),
    sizeText: formatProgressSize(safeReceived, safeTotal),
  };
};

/**
 * 推送结果的展示：徽标文字与色调
 * @param result - 推送结果；还没推送到这台服务器时为 undefined
 * @returns 展示数据；没有结果时为 null
 */
export const pushResultView = (
  result: PushResult | undefined,
): { readonly text: string; readonly tone: 'ok' | 'info' | 'danger' } | null => {
  if (result === undefined) return null;
  if (!result.ok) return { text: '失败', tone: 'danger' };
  if (result.skipped) return { text: '已跳过', tone: 'info' };
  return { text: '已安装', tone: 'ok' };
};

/**
 * 推送结果的汇总
 */
export interface PushSummary {
  /** 目标台数 */
  readonly total: number;
  /** 成功的台数（已装同版本被跳过也算成功） */
  readonly ok: number;
  /** 其中被跳过的台数：服务器上已经有这个版本，不需要再装 */
  readonly skipped: number;
  /** 失败的台数 */
  readonly failed: number;
}

/**
 * 汇总逐台推送结果
 * 失败以 ok 为准：ok 为 false 就是失败，与 skipped 无关；
 * skipped 只是「这次没装，因为已经有了」，属于成功的一种。
 * @param results - 每台服务器一条的推送结果
 * @returns 汇总
 */
export const summarizePush = (results: readonly PushResult[]): PushSummary => {
  let ok = 0;
  let skipped = 0;
  let failed = 0;
  for (const result of results) {
    if (!result.ok) {
      failed += 1;
      continue;
    }
    ok += 1;
    if (result.skipped) skipped += 1;
  }
  return { total: results.length, ok, skipped, failed };
};

/**
 * 推送结束后的提示文案：有失败台数时不能说「安装完成」
 * @param summary - 推送结果汇总
 * @returns 提示文案
 */
export const pushSummaryText = (summary: PushSummary): string => {
  if (summary.total === 0) return '没有需要推送的服务器';
  if (summary.failed === 0) {
    if (summary.skipped === 0) return '推送安装完成';
    return `推送安装完成（${summary.skipped} 台已装该版本，跳过）`;
  }
  if (summary.ok === 0) return `推送失败：${summary.failed} 台都没装上`;
  return `推送完成，但有 ${summary.failed} 台失败`;
};

/**
 * 推送失败时的汇总文案
 * 每台失败的具体原因由推送区逐台显示（每台下面一行红字），这里只说结论，不重复。
 * @param summary - 推送结果汇总
 * @returns 说明文案；没有失败时返回空串
 */
export const failedPushText = (summary: PushSummary): string => {
  if (summary.failed === 0) return '';
  if (summary.ok === 0) return `推送失败：${summary.failed} 台都没装上，具体原因见每台下方`;
  return `推送完成，但有 ${summary.failed} 台失败，具体原因见每台下方`;
};

/**
 * 本地包库排序：下载时间新的在前；下载时间未知的排在最后，不改入参
 * @param packages - 原始包列表
 * @returns 排好序的包列表
 */
export const sortPackages = (packages: readonly LocalPackage[]): LocalPackage[] =>
  [...packages].sort((left, right) => {
    if (left.downloadedAt === null) return right.downloadedAt === null ? 0 : 1;
    if (right.downloadedAt === null) return -1;
    return right.downloadedAt - left.downloadedAt;
  });

/** 一台服务器的 Arthas 现状：探测到的已装版本与 boot jar 的大版本 */
export interface ServerArthasState {
  readonly serverId: string;
  readonly serverName: string;
  /** 是否开了「提交前对比」：推送这类服务器前要先确认 */
  readonly compareBeforeApply: boolean;
  /** 登录用户 ~/.arthas/lib 下已装的版本 */
  readonly installedVersions: readonly string[];
  /** boot jar 的大版本（3 或 4）；读不出来为 null */
  readonly bootJarMajorVersion: number | null;
  /** boot jar 是否存在：不存在就谈不上版本冲突 */
  readonly bootJarExists: boolean;
  /**
   * 探测没拿到可信结果时的说明（还没探测到 / 探测失败的原因）。
   * 为 null 表示探测成功，下面的已装版本与 boot 大版本可信；不为 null 时
   * 界面不能说「未安装，将安装」——那会把「连不上」说成「没装」。
   */
  readonly probeNote: string | null;
}

/** 推送时这台服务器会采取的动作 */
export type PushAction = 'skip' | 'install' | 'unknown';

/** 一台服务器的推送计划 */
export interface ServerPushPlan {
  readonly serverId: string;
  readonly serverName: string;
  /** 推送这类服务器前要不要先确认（开了「提交前对比」的服务器） */
  readonly needsConfirm: boolean;
  /** 跳过、安装，还是情况不明（没选版本 / 没探测到） */
  readonly action: PushAction;
  /** 给用户看的一句话，如「已装 3.7.3，将跳过」 */
  readonly reason: string;
  /** 库的大版本与 boot jar 不一致（或校验不了）时的提醒；没有则 null */
  readonly warning: string | null;
}

/**
 * 版本是否与这台服务器的 boot jar 匹配：给出提醒文案，匹配时返回 null
 * @param state - 服务器现状
 * @param major - 要推送的版本的大版本
 * @returns 提醒文案；没有提醒时为 null
 */
const mismatchWarning = (state: ServerArthasState, major: number | null): string | null => {
  if (major === null) return null;
  const bootMajor = state.bootJarMajorVersion;
  if (bootMajor !== null) {
    if (major === bootMajor) return null;
    return `boot jar ${bootMajor}.x 与 Arthas 大版本 ${major}.x 不匹配：${bootMajor}.x 的 boot 只认 ${bootMajor}.x 的库`;
  }
  // boot jar 在，但读不到它的大版本：探测是用 unzip 读 manifest 的，服务器上没有 unzip 就读不出来。
  // 这时校验不了版本是否匹配，要说出来，不能当作「没问题」
  if (state.bootJarExists) {
    return '读不到 boot jar 的大版本（服务器上没有 unzip 时读不了），无法校验版本是否匹配';
  }
  return null;
};

/**
 * 推导每台服务器推送时会采取的动作：已装同版本的直接跳过，其余安装（实施约定 §5.7）
 * @param states - 各服务器的现状
 * @param version - 要推送的版本
 * @returns 每台服务器的计划，顺序与入参一致
 */
export const planPush = (
  states: readonly ServerArthasState[],
  version: string,
): ServerPushPlan[] => {
  const target = version.trim();
  return states.map((state) => {
    const base = {
      serverId: state.serverId,
      serverName: state.serverName,
      needsConfirm: state.compareBeforeApply,
    };
    // 还没选包：说清楚是「没选」，不要拼出「将安装 」这种断句
    if (target === '') {
      return { ...base, action: 'unknown', reason: '还没在本地包库里选要推送的版本', warning: null };
    }
    // 没探测到（还在探测 / 探测失败）：不知道装没装，不能说「未安装，将安装」
    if (state.probeNote !== null) {
      return { ...base, action: 'unknown', reason: state.probeNote, warning: null };
    }
    // 已装版本来自远端 ls -1 的原样结果（没有排序），这里按语义版本从新到旧排
    const installed = sortVersions(filterVersions(state.installedVersions), 'desc');
    const major = majorVersionOf(target);
    const warning = mismatchWarning(state, major);
    if (installed.includes(target)) {
      return { ...base, action: 'skip', reason: `已装 ${target}，将跳过`, warning };
    }
    if (installed.length > 0) {
      return { ...base, action: 'install', reason: `已装 ${installed[0]}，将安装 ${target}`, warning };
    }
    const bootText = state.bootJarMajorVersion === null ? '' : `（boot 为 ${state.bootJarMajorVersion}.x）`;
    return { ...base, action: 'install', reason: `未安装${bootText}，将安装 ${target}`, warning };
  });
};

/**
 * 推送结束后要提醒的事：库装上了，但这些机器上的 boot jar 与它不是同一个大版本
 *
 * 推送只装库、不动已存在的 boot jar（那是同一台机器上多个节点共用的文件），所以推完 4.x 的库，
 * 一台 boot jar 是 3.x 的机器依然热更新不了：3.x 的 boot 只认 3.x 的库。
 * 这件事必须在推送结束时直接说出来，不能只让用户自己从推送计划那行小字里推出来。
 *
 * 传入的 states 要用推送后重新探测过的：开了「一并更新 boot jar」时 boot jar 已经被换掉，
 * 重新探测后大版本对上了，这条提醒自然不会出现。
 * @param states - 各服务器的现状（推送后重新探测过的）
 * @param version - 推送的版本
 * @param results - 每台服务器的推送结果
 * @returns 提醒文案；没有问题时为 null
 */
export const bootJarMismatchNotice = (
  states: readonly ServerArthasState[],
  version: string,
  results: readonly PushResult[],
): string | null => {
  const target = version.trim();
  const major = majorVersionOf(target);
  if (major === null) return null;
  const byId = new Map(states.map((state) => [state.serverId, state]));
  const mismatched = results
    // 只看这次真的装了库的机器：跳过的（早就装过同版本）不算这次的成果
    .filter((result) => result.ok && !result.skipped)
    .map((result) => byId.get(result.serverId))
    .filter((state): state is ServerArthasState => state !== undefined)
    .filter((state) => state.bootJarMajorVersion !== null && state.bootJarMajorVersion !== major);
  if (mismatched.length === 0) return null;
  const names = mismatched.map((state) => `${state.serverName}（boot jar ${state.bootJarMajorVersion}.x）`);
  const bootMajors = [...new Set(mismatched.map((state) => state.bootJarMajorVersion))].map(
    (value) => `${value}.x`,
  );
  return (
    `Arthas ${target} 已装到 ${names.join('、')}，但这些机器上的 boot jar 与它不是同一个大版本：` +
    `${major}.x 的库要配 ${major}.x 的 boot jar，热更新仍会失败。` +
    `请在「Arthas」页改推 ${bootMajors.join('、')} 的版本，` +
    `或在服务器配置里开启「一并更新 boot jar」后重新推送（boot jar 是多个节点共用的文件，覆盖前会自动备份）。`
  );
};

/**
 * 依据各服务器的现状给出一个建议的下载版本：与 boot jar 的大版本一致，
 * 并优先沿用服务器上已装的版本（方案 §6）。
 *
 * 只用探测成功的服务器：没探测到的时候 boot 大版本是 null，按「未知大版本」去选会选到
 * 另一个大版本的最新版（比如给 3.x 的 boot 选 4.x）。候选列表给了官方版本时，
 * 「都没有」就取该大版本的最新版（方案 §6 的兜底）。
 * @param states - 各服务器的现状
 * @param candidates - 候选版本（官方版本列表）
 * @returns 建议的版本；一个都没有时为 null
 */export const suggestDefaultVersion = (
  states: readonly ServerArthasState[],
  candidates: readonly string[],
): string | null => {
  for (const state of states) {
    if (state.probeNote !== null) continue;
    const version = pickDefaultVersion(state.installedVersions, candidates, state.bootJarMajorVersion);
    if (version !== null) return version;
  }
  return null;
};
