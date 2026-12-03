/**
 * @file probe-view.ts 的单测：状态框（Arthas / Java / boot）、实际会用的版本与版本提醒、探测状态文案、测试连接结果文案
 */
import { describe, expect, it } from 'vitest';
import {
  arthasWarningsOf,
  arthasZoneOf,
  bootZoneOf,
  effectiveArthasVersionOf,
  javaZoneOf,
  latestVersionOf,
  needArthasInstall,
  probeStatusTextOf,
  probeStatusToneOf,
  probeZonesOf,
  testConnectionTextOf,
  toneClassOf,
} from '../../../src/components/servers/probe-view';
import type { ProbeSnapshot } from '../../../src/composables/useProbe';
import type { ServerEnvInfo } from '../../../src/types/probe';
import { makeServer } from '../../helpers';

/** 构造一份环境信息（覆盖字段全量合并） */
const makeEnv = (overrides: Partial<ServerEnvInfo>): ServerEnvInfo => ({
  javaVersion: '1.8.0_332',
  arthasVersions: ['3.7.3'],
  bootJarExists: true,
  bootJarMajorVersion: 3,
  hasUnzip: true,
  hasJar: true,
  ...overrides,
});

/** 构造一份探测快照 */
const makeSnapshot = (env: ServerEnvInfo): ProbeSnapshot => ({
  serverId: 's1',
  processes: [],
  env,
  at: new Date(2026, 11, 2, 10, 20).getTime(),
});

describe('色调类名', () => {
  it('映射到全局样式里的颜色类', () => {
    expect(toneClassOf('ok')).toBe('ok-text');
    expect(toneClassOf('warn')).toBe('warn-text');
    expect(toneClassOf('danger')).toBe('danger-text');
    expect(toneClassOf('muted')).toBe('muted');
  });
});

describe('版本列表', () => {
  it('取最高版本；空列表或没有合法版本时没有最高版本', () => {
    expect(latestVersionOf(['3.7.3', '4.3.6', '3.7.4'])).toBe('4.3.6');
    expect(latestVersionOf([])).toBeNull();
    // 非法版本（不是 x.y.z）不参与比较：与非数字段按 0 处理的口径来自 core/arthas-versions.ts
    expect(latestVersionOf(['3.7.3', '坏版本'])).toBe('3.7.3');
    expect(latestVersionOf(['坏版本'])).toBeNull();
  });
});

describe('Arthas 状态框', () => {
  it('一个版本都没装也没指定：显示未安装（界面据此给「安装」入口）', () => {
    const server = makeServer({ id: 's1' });
    expect(arthasZoneOf(makeEnv({ arthasVersions: [] }), server)).toMatchObject({
      label: '✗ Arthas',
      value: '未安装',
      tone: 'danger',
      effectiveVersion: null,
    });
  });

  it('装了一个版本：显示会用的那个版本', () => {
    const server = makeServer({ id: 's1' });
    expect(arthasZoneOf(makeEnv({ arthasVersions: ['3.7.3'] }), server)).toMatchObject({
      label: '✓ Arthas',
      value: '3.7.3',
      tone: 'ok',
      effectiveVersion: '3.7.3',
    });
  });

  it('装了多个版本：显示最高的那个，其余的也说出来', () => {
    const server = makeServer({ id: 's1' });
    // boot 也是 4.x：版本对得上，没有提醒
    const env = makeEnv({ arthasVersions: ['3.7.3', '4.3.6'], bootJarMajorVersion: 4 });
    expect(arthasZoneOf(env, server)).toMatchObject({
      label: '✓ Arthas',
      value: '4.3.6（另有 3.7.3）',
      tone: 'ok',
    });
  });

  it('配置里指定了版本：就用指定的那个，不是最高的那个', () => {
    const server = makeServer({ id: 's1', arthasVersion: '3.7.3' });
    expect(effectiveArthasVersionOf(makeEnv({ arthasVersions: ['3.7.3', '4.3.6'] }), server)).toBe('3.7.3');
    expect(arthasZoneOf(makeEnv({ arthasVersions: ['3.7.3', '4.3.6'] }), server)).toMatchObject({
      label: '✓ Arthas',
      value: '3.7.3（另有 4.3.6）',
      effectiveVersion: '3.7.3',
    });
  });

  it('指定的那个版本这台机器上没装：显示成黄色并写明原因', () => {
    const server = makeServer({ id: 's1', arthasVersion: '3.7.3' });
    const zone = arthasZoneOf(makeEnv({ arthasVersions: ['4.3.6'] }), server);
    expect(zone.label).toBe('⚠ Arthas');
    expect(zone.value).toBe('3.7.3（未安装）');
    expect(zone.tone).toBe('warn');
    expect(zone.warning).toContain('配置指定的版本 3.7.3 未安装在这台服务器上');
  });

  it('boot jar 的大版本与要用的版本对不上：提醒 3.x 的 boot 只认 3.x 的库', () => {
    const server = makeServer({ id: 's1' });
    const env = makeEnv({ arthasVersions: ['4.3.6'], bootJarMajorVersion: 3 });
    const zone = arthasZoneOf(env, server);
    expect(zone.tone).toBe('warn');
    expect(zone.label).toBe('⚠ Arthas');
    expect(zone.warning).toContain('boot jar 3.x 与 Arthas 4.3.6（4.x）不匹配');
    expect(zone.warning).toContain('3.x 的 boot 只认 3.x 的库');
  });

  it('版本对得上时没有提醒', () => {
    const server = makeServer({ id: 's1' });
    expect(arthasWarningsOf(makeEnv({ arthasVersions: ['3.7.3'], bootJarMajorVersion: 3 }), server)).toEqual([]);
  });

  it('读不出 boot 的大版本时不做提醒（不能凭猜报错）', () => {
    const server = makeServer({ id: 's1' });
    expect(arthasWarningsOf(makeEnv({ arthasVersions: ['4.3.6'], bootJarMajorVersion: null }), server)).toEqual([]);
  });
});

describe('Java 与 boot 状态框', () => {
  it('Java 版本取不到时是危险色调', () => {
    expect(javaZoneOf(makeEnv({ javaVersion: null }))).toEqual({
      label: '✗ Java',
      value: '未取到版本',
      tone: 'danger',
    });
    expect(javaZoneOf(makeEnv({ javaVersion: '1.8.0_332' }))).toEqual({
      label: '✓ Java',
      value: '1.8.0_332',
      tone: 'ok',
    });
  });

  it('boot jar 不存在时说明未就绪，并带上配置的路径', () => {
    expect(bootZoneOf(makeEnv({ bootJarExists: false }), '/app/arthas/arthas-boot.jar')).toEqual({
      label: '✗ boot',
      value: '/app/arthas/arthas-boot.jar（未就绪）',
      tone: 'danger',
    });
    expect(bootZoneOf(makeEnv({ bootJarExists: true }), '/app/arthas/arthas-boot.jar')).toEqual({
      label: '✓ boot',
      value: '/app/arthas/arthas-boot.jar',
      tone: 'ok',
    });
  });
});

describe('三个状态框', () => {
  it('没有探测结果时全部显示「未探测」', () => {
    expect(probeZonesOf(null, makeServer({ id: 's1' }))).toEqual({
      arthas: { label: 'Arthas', value: '未探测', tone: 'muted', effectiveVersion: null, warning: null },
      java: { label: 'Java', value: '未探测', tone: 'muted' },
      boot: { label: 'boot', value: '未探测', tone: 'muted' },
    });
  });

  it('有探测结果时按结果推导', () => {
    const zones = probeZonesOf(makeSnapshot(makeEnv({})), makeServer({ id: 's1' }));
    expect(zones.arthas.value).toBe('3.7.3');
    expect(zones.java.value).toBe('1.8.0_332');
    expect(zones.boot.value).toBe('/app/arthas/arthas-boot.jar');
  });
});

describe('安装入口', () => {
  it('要用的版本这台机器上没有：要给「安装」入口', () => {
    const server = makeServer({ id: 's1' });
    expect(needArthasInstall(makeEnv({ arthasVersions: [] }), server)).toBe(true);
    expect(needArthasInstall(makeEnv({ arthasVersions: ['3.7.3'] }), server)).toBe(false);
    // 指定了一个没装的版本：也要能去装
    const specified = makeServer({ id: 's1', arthasVersion: '3.7.3' });
    expect(needArthasInstall(makeEnv({ arthasVersions: ['4.3.6'] }), specified)).toBe(true);
  });

  it('还没探测：不知道装没装，不给入口', () => {
    expect(needArthasInstall(null, makeServer({ id: 's1' }))).toBe(false);
  });
});

describe('探测状态文案', () => {
  it('没有错误时：没探测过是「尚未探测」，探测过是「连接正常」', () => {
    expect(probeStatusTextOf(null, '')).toBe('尚未探测');
    expect(probeStatusTextOf(makeSnapshot(makeEnv({})), '')).toBe('连接正常');
  });

  it('有错误时以错误为准', () => {
    expect(probeStatusTextOf(null, '连接超时')).toBe('连接超时');
    expect(probeStatusToneOf(null, '连接超时')).toBe('danger');
  });

  it('色调：未探测是 muted，连接正常是 ok', () => {
    expect(probeStatusToneOf(null, '')).toBe('muted');
    expect(probeStatusToneOf(makeSnapshot(makeEnv({})), '')).toBe('ok');
  });
});

describe('测试连接结果文案', () => {
  it('没有探测结果时只说连上了', () => {
    expect(testConnectionTextOf(null)).toBe('连接成功');
  });

  it('有探测结果时把 Java 与 Arthas 版本一并带上', () => {
    const snapshot = makeSnapshot(makeEnv({}));
    expect(testConnectionTextOf(snapshot)).toBe('连接成功，Java 1.8.0_332，Arthas 3.7.3');
  });

  it('探测结果里没有版本时也不多写东西', () => {
    const snapshot = makeSnapshot(makeEnv({ javaVersion: null, arthasVersions: [] }));
    expect(testConnectionTextOf(snapshot)).toBe('连接成功');
  });
});
