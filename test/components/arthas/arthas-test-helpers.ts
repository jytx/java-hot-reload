/**
 * @file Arthas 页组件测试的公共夹具：假宿主、服务器与包库数据、挂载面板
 *
 * 面板的测试分成两组（页面本身 / 勾选状态与生产确认），夹具放这里，两组共用。
 */
import { vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ArthasPanel from '../../../src/components/arthas/ArthasPanel.vue';
import { useArthasSelection } from '../../../src/components/arthas/arthas-selection';
import { resetArthasPageState } from '../../../src/components/arthas/arthas-page-state';
import { useConfig } from '../../../src/composables/useConfig';
import { useNav } from '../../../src/composables/useNav';
import { useProbe } from '../../../src/composables/useProbe';
import type { HostServices, LocalPackage } from '../../../src/types/host';
import type { ServerEnvInfo } from '../../../src/types/probe';
import { installDbStorageMock, makeServer } from '../../helpers';

/** 假宿主的服务能力 */
export interface ServicesMock {
  listArthasVersions: ReturnType<typeof vi.fn>;
  downloadArthas: ReturnType<typeof vi.fn>;
  listLocalPackages: ReturnType<typeof vi.fn>;
  pushArthas: ReturnType<typeof vi.fn>;
  openDataDir: ReturnType<typeof vi.fn>;
  probe: ReturnType<typeof vi.fn>;
}

const MB = 1024 * 1024;

/** 两台测试环境的服务器 */
export const SERVERS = [
  makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101' }),
  makeServer({ id: 's2', name: '192.168.1.102', host: '192.168.1.102' }),
];

/** 一台开了提交前对比的服务器（推送它之前要先确认） */
export const PROD_SERVER = makeServer({
  id: 'prod',
  name: '192.168.1.103',
  host: '192.168.1.103',
  env: '生产',
  compareBeforeApply: true,
});

/**
 * 构造一个本地包
 * @param version - 包版本
 * @param sizeMb - 包大小（MB）
 * @param day - 下载日期（几号）
 * @returns 本地包
 */
export const makePackage = (version: string, sizeMb: number, day: number): LocalPackage => ({
  version,
  path: `/Users/dev/.ztools/java-hot-reload/arthas/arthas-packaging-${version}-bin.zip`,
  size: sizeMb * MB,
  downloadedAt: Date.UTC(2026, 11, day),
});

/** 本地包库里的两个包 */
export const PACKAGES: LocalPackage[] = [makePackage('3.7.3', 18.9, 2), makePackage('4.3.6', 17.2, 1)];

/**
 * 构造探测到的环境：boot jar 都是 3.x
 * @param arthasVersions - 已装的 Arthas 版本
 * @returns 环境信息
 */
export const makeEnv = (arthasVersions: readonly string[]): ServerEnvInfo => ({
  javaVersion: '1.8.0_332',
  arthasVersions: [...arthasVersions],
  bootJarExists: true,
  bootJarMajorVersion: 3,
  hasUnzip: true,
  hasJar: true,
});

/** 各服务器的探测结果：第一台已装 3.7.3，第二台没装 */
export const ENVS: Record<string, ServerEnvInfo> = {
  s1: makeEnv(['3.7.3']),
  s2: makeEnv([]),
  prod: makeEnv([]),
};

/**
 * 装好假的宿主与数据
 * @param serversToStore - 预置到 dbStorage 的服务器列表；不写就用默认的两台测试服务器
 */
export const setupHost = (
  serversToStore: readonly (typeof SERVERS)[number][] = SERVERS,
): void => {
  const { storage } = installDbStorageMock();
  storage.set('hr:servers', JSON.stringify(serversToStore));
  useConfig().reload();
  useProbe().invalidateAll();
  useArthasSelection().reset();
  resetArthasPageState();
  useNav().goTo('arthas', {});
};

/**
 * 挂载 Arthas 页并等异步的探测与包库读取结束
 * @returns 组件包装器
 */
export const mountPanel = async (): Promise<VueWrapper> => {
  const wrapper = mount(ArthasPanel, { attachTo: document.body });
  await flushPromises();
  return wrapper;
};

/**
 * 读复选框的勾选状态
 * @param item - 测试工具找到的节点
 * @returns 是否勾选
 */
export const isChecked = (item: { element: Element }): boolean => (item.element as HTMLInputElement).checked;

/**
 * 造一套假的服务能力并装到 window.services 上
 * @returns 假宿主的服务能力
 */
export const installServices = (): ServicesMock => {
  const services: ServicesMock = {
    listArthasVersions: vi.fn().mockResolvedValue({ ok: true, versions: ['4.3.6', '3.7.3'], error: null }),
    downloadArthas: vi.fn().mockResolvedValue({ ok: true, path: '/tmp/arthas.zip', error: null }),
    listLocalPackages: vi.fn().mockResolvedValue(PACKAGES),
    pushArthas: vi.fn().mockResolvedValue([
      { serverId: 's1', ok: true, skipped: false, error: null },
      { serverId: 's2', ok: true, skipped: false, error: null },
    ]),
    openDataDir: vi.fn(),
    probe: vi.fn().mockImplementation(async (server: { id: string }) => ({
      ok: true,
      processes: [],
      env: ENVS[server.id],
    })),
  };
  window.services = services as unknown as HostServices;
  return services;
};
