/**
 * @file 探测结果的展示推导（纯函数）：Arthas / Java / boot jar 的状态框、实际会用的 Arthas 版本、
 *        版本不匹配的提醒、探测状态文案、测试连接结果文案
 *
 * 探测本身在 src/composables/useProbe.ts（有 60 秒共享缓存），本文件只负责把探测结果翻译成界面上的字。
 * 全部是纯函数：不改入参、不读全局状态，单测直接覆盖。
 *
 * 版本相关的算法复用 src/core/arthas-versions.ts（同一套规则只留一份）：
 * 服务器页不再自己写一份 compareVersions。
 */
import type { ServerEnvInfo } from '../../types/probe';
import type { ServerConfig } from '../../types/config';
import type { ProbeSnapshot } from '../../composables/useProbe';
import { filterVersions, majorVersionOf, sortVersions } from '../../core/arthas-versions';

/** 状态框色调：与全局样式 .ok-text / .warn-text / .danger-text / .muted 对应 */
export type ZoneTone = 'ok' | 'warn' | 'danger' | 'muted';

/** 一个状态框（对应布局图里的 .zone） */
export interface ZoneView {
  /** 标签（带图标，如「✓ Arthas」） */
  readonly label: string;
  /** 值（如「3.7.3」「未安装」） */
  readonly value: string;
  /** 色调 */
  readonly tone: ZoneTone;
}

/** Arthas 状态框：多带「实际会用的版本」与版本不匹配的提醒 */
export interface ArthasZoneView extends ZoneView {
  /** 实际会用的版本；没有则为 null */
  readonly effectiveVersion: string | null;
  /** 版本相关的提醒（指定版本没装、boot 大版本不匹配）；没有则为 null */
  readonly warning: string | null;
}

/** 探测结果对应的三个状态框 */
export interface ProbeZones {
  readonly arthas: ArthasZoneView;
  readonly java: ZoneView;
  readonly boot: ZoneView;
}

/**
 * 色调对应的文字颜色类名
 * @param tone - 色调
 * @returns 全局样式里的颜色类名
 */
export const toneClassOf = (tone: ZoneTone): string => {
  if (tone === 'ok') return 'ok-text';
  if (tone === 'warn') return 'warn-text';
  if (tone === 'danger') return 'danger-text';
  return 'muted';
};

/**
 * 版本列表里的最高版本（「使用版本」留空时自动取的就是它）
 * @param versions - 版本列表
 * @returns 最高版本；列表为空或没有合法版本时为 null
 */
export const latestVersionOf = (versions: readonly string[]): string | null => {
  const sorted = sortVersions(filterVersions(versions), 'desc');
  return sorted.length > 0 ? sorted[0] : null;
};

/** 还没探测时的状态框 */
const unprobedZone = (label: string): ZoneView => ({ label, value: '未探测', tone: 'muted' });

/** 还没探测时的 Arthas 状态框 */
const unprobedArthasZone = (): ArthasZoneView => ({
  label: 'Arthas',
  value: '未探测',
  tone: 'muted',
  effectiveVersion: null,
  warning: null,
});

/**
 * 这次实际会用的 Arthas 版本
 *
 * 口径与链路一致（public/host/arthas/arthas-remote.js 的 resolveArthasVersion）：
 * 配置里指定了就用它，没指定就取登录用户已装的最高版本。
 * @param env - 探测到的远端环境
 * @param server - 服务器配置
 * @returns 会用的版本；既没指定也没装时为 null
 */
export const effectiveArthasVersionOf = (env: ServerEnvInfo, server: ServerConfig): string | null => {
  const specified = server.arthasVersion.trim();
  if (specified !== '') return specified;
  return latestVersionOf(env.arthasVersions);
};

/**
 * 版本相关的提醒
 *
 * 两种情况都会让热更新失败，所以要在卡片上写出来：
 * 1. 配置指定的版本没装在这台机器上；
 * 2. 要用的版本与 boot jar 的大版本对不上（3.x 的 boot 只认 3.x 的库，boot 源码里有大版本硬校验）。
 * @param env - 探测到的远端环境
 * @param server - 服务器配置
 * @returns 提醒列表；没有问题时为空数组
 */
export const arthasWarningsOf = (env: ServerEnvInfo, server: ServerConfig): string[] => {
  const warnings: string[] = [];
  const specified = server.arthasVersion.trim();
  if (specified !== '' && !env.arthasVersions.includes(specified)) {
    warnings.push(`配置指定的版本 ${specified} 未安装在这台服务器上`);
  }
  const effective = effectiveArthasVersionOf(env, server);
  const major = effective === null ? null : majorVersionOf(effective);
  const bootMajor = env.bootJarMajorVersion;
  if (major !== null && bootMajor !== null && major !== bootMajor) {
    warnings.push(
      `boot jar ${bootMajor}.x 与 Arthas ${effective}（${major}.x）不匹配：${bootMajor}.x 的 boot 只认 ${bootMajor}.x 的库`,
    );
  }
  return warnings;
};

/**
 * Arthas 状态框：显示的是「实际会用的那个版本」，不是单纯罗列已装的版本
 * @param env - 探测到的远端环境
 * @param server - 服务器配置
 * @returns 状态框
 */
export const arthasZoneOf = (env: ServerEnvInfo, server: ServerConfig): ArthasZoneView => {
  const effective = effectiveArthasVersionOf(env, server);
  const warnings = arthasWarningsOf(env, server);
  const warning = warnings.length > 0 ? warnings.join('；') : null;
  if (effective === null) {
    // 既没指定也没装：给「安装」入口
    return { label: '✗ Arthas', value: '未安装', tone: 'danger', effectiveVersion: null, warning };
  }
  const others = env.arthasVersions.filter((item) => item !== effective);
  const value = others.length === 0 ? effective : `${effective}（另有 ${others.join('、')}）`;
  if (!env.arthasVersions.includes(effective)) {
    // 要用的版本这台机器上没有：显示出来，别让它看着像是好的
    return {
      label: '⚠ Arthas',
      value: `${effective}（未安装）`,
      tone: 'warn',
      effectiveVersion: effective,
      warning,
    };
  }
  return {
    label: warnings.length > 0 ? '⚠ Arthas' : '✓ Arthas',
    value,
    tone: warnings.length > 0 ? 'warn' : 'ok',
    effectiveVersion: effective,
    warning,
  };
};

/**
 * Java 状态框
 * @param env - 探测到的远端环境
 * @returns 状态框
 */
export const javaZoneOf = (env: ServerEnvInfo): ZoneView =>
  env.javaVersion === null
    ? { label: '✗ Java', value: '未取到版本', tone: 'danger' }
    : { label: '✓ Java', value: env.javaVersion, tone: 'ok' };

/**
 * boot jar 状态框：值给的是配置的路径，方便核对是不是指对了文件
 * @param env - 探测到的远端环境
 * @param bootJarPath - 配置里的 boot jar 路径
 * @returns 状态框
 */
export const bootZoneOf = (env: ServerEnvInfo, bootJarPath: string): ZoneView =>
  env.bootJarExists
    ? { label: '✓ boot', value: bootJarPath, tone: 'ok' }
    : { label: '✗ boot', value: `${bootJarPath}（未就绪）`, tone: 'danger' };

/**
 * 三个状态框：没有探测结果时全部显示「未探测」
 * @param snapshot - 探测快照；没探测过时为 null
 * @param server - 服务器配置（Arthas 状态框要看它指定的版本）
 * @returns 三个状态框
 */
export const probeZonesOf = (snapshot: ProbeSnapshot | null, server: ServerConfig): ProbeZones => {
  if (snapshot === null) {
    return {
      arthas: unprobedArthasZone(),
      java: unprobedZone('Java'),
      boot: unprobedZone('boot'),
    };
  }
  return {
    arthas: arthasZoneOf(snapshot.env, server),
    java: javaZoneOf(snapshot.env),
    boot: bootZoneOf(snapshot.env, server.bootJarPath),
  };
};

/**
 * 是否要给「安装」入口：实际会用的那个版本在这台机器上没有
 * @param env - 探测到的远端环境；没探测过时为 null
 * @param server - 服务器配置
 * @returns 需要引导去安装时为 true
 */
export const needArthasInstall = (env: ServerEnvInfo | null, server: ServerConfig): boolean => {
  if (env === null) return false;
  const effective = effectiveArthasVersionOf(env, server);
  return effective === null || !env.arthasVersions.includes(effective);
};

/**
 * 探测状态文案：失败原因优先，其次「尚未探测」「连接正常」
 * @param snapshot - 探测快照
 * @param error - 最近一次探测的错误信息（空串表示没有错误）
 * @returns 状态文案
 */
export const probeStatusTextOf = (snapshot: ProbeSnapshot | null, error: string): string => {
  if (error !== '') return error;
  return snapshot === null ? '尚未探测' : '连接正常';
};

/**
 * 探测状态色调
 * @param snapshot - 探测快照
 * @param error - 最近一次探测的错误信息（空串表示没有错误）
 * @returns 色调
 */
export const probeStatusToneOf = (snapshot: ProbeSnapshot | null, error: string): ZoneTone => {
  if (error !== '') return 'danger';
  return snapshot === null ? 'muted' : 'ok';
};

/**
 * 测试连接成功后的文案：结果与当前这份配置对得上时，把 Java 与 Arthas 版本一并带上
 * （版面上与布局图一致：「✓ 连接成功，Java 1.8.0_332，Arthas 3.7.3」）
 * @param snapshot - 与当前配置匹配的探测快照；没有或对不上就只说连上了
 * @returns 结果文案
 */
export const testConnectionTextOf = (snapshot: ProbeSnapshot | null): string => {
  if (snapshot === null) return '连接成功';
  const java = snapshot.env.javaVersion;
  const arthas = latestVersionOf(snapshot.env.arthasVersions);
  const parts: string[] = [];
  if (java !== null) parts.push(`Java ${java}`);
  if (arthas !== null) parts.push(`Arthas ${arthas}`);
  return parts.length === 0 ? '连接成功' : `连接成功，${parts.join('，')}`;
};
