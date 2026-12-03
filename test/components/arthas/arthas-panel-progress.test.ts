/**
 * @file Arthas 页「进行中状态常驻」与「改选包」的组件测试
 *
 * 下载与推送在宿主那边跑，页签切换只是卸载重建组件：是否在跑、进度、结果放在模块级
 * （src/components/arthas/arthas-page-state.ts），切走再回来不能丢（评审问题 M14）；
 * 换了一个要推送的包，上一轮的结果徽标要清掉（评审问题 L24）。
 * 夹具与 arthas-panel.test.ts 共用（arthas-test-helpers.ts）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import type { DownloadEvent } from '../../../src/types/run';
import type { PushResult } from '../../../src/types/host';
import { deferred } from '../../helpers';
import {
  installServices,
  mountPanel,
  setupHost,
  type ServicesMock,
} from './arthas-test-helpers';

let services: ServicesMock;

const MB = 1024 * 1024;

/**
 * 推一条推送阶段的 hr:download 进度事件（与 preload 的 event-bridge 同形）
 * @param serverId - 目标服务器
 * @param receivedMb - 已推送的字节数（MB）
 */
const emitPushProgress = (serverId: string, receivedMb: number): void => {
  const detail: DownloadEvent = {
    version: '3.7.3',
    received: receivedMb * MB,
    total: 18.9 * MB,
    done: false,
    error: null,
    stage: 'push',
    serverId,
    serverName: serverId,
    mirror: null,
  };
  document.dispatchEvent(new CustomEvent<DownloadEvent>('hr:download', { detail }));
};

/** 一台跳过、一台失败的推送结果 */
const MIXED_RESULTS: PushResult[] = [
  { serverId: 's1', ok: true, skipped: true, error: null },
  { serverId: 's2', ok: false, skipped: false, error: '解压失败：没有 unzip 也没有 jar' },
];

beforeEach(() => {
  services = installServices();
  setupHost();
});

describe('Arthas 页进行中的状态常驻', () => {
  it('推送进行中切走再回来：按钮仍是「推送中…」，进度条还在', async () => {
    const pending = deferred<PushResult[]>();
    services.pushArthas.mockReturnValue(pending.promise);
    const wrapper = await mountPanel();
    await wrapper.find('#arthas-push').trigger('click');
    emitPushProgress('s1', 5);
    await flushPromises();
    expect(wrapper.find('#arthas-push').text()).toBe('推送中…');
    wrapper.unmount();

    // 切到别的页签再回来：面板卸载重建，宿主那边的推送还在跑
    const again = await mountPanel();
    expect(again.find('#arthas-push').text()).toBe('推送中…');
    expect(again.find('#arthas-push').attributes('disabled')).toBeDefined();
    expect(again.find('.arthas-progress').text()).toContain('26%');

    pending.resolve(MIXED_RESULTS);
    await flushPromises();
    expect(again.find('#arthas-push').text()).toBe('推送并安装');
    again.unmount();
  });

  it('推送完成后切走再回来：逐台的结果徽标还在', async () => {
    services.pushArthas.mockResolvedValue(MIXED_RESULTS);
    const wrapper = await mountPanel();
    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.push-result')).toHaveLength(2);
    wrapper.unmount();

    const again = await mountPanel();
    expect(again.findAll('.push-result').map((item) => item.text())).toEqual(['已跳过', '失败']);
    expect(again.text()).toContain('解压失败：没有 unzip 也没有 jar');
    again.unmount();
  });

  it('推送进行中面板卸载了，推送结束后状态照样落定', async () => {
    const pending = deferred<PushResult[]>();
    services.pushArthas.mockReturnValue(pending.promise);
    const wrapper = await mountPanel();
    await wrapper.find('#arthas-push').trigger('click');
    wrapper.unmount();

    pending.resolve(MIXED_RESULTS);
    await flushPromises();

    const again = await mountPanel();
    expect(again.find('#arthas-push').text()).toBe('推送并安装');
    expect(again.find('#arthas-push').attributes('disabled')).toBeUndefined();
    expect(again.findAll('.push-result')).toHaveLength(2);
    again.unmount();
  });

  it('面板卸载后进度事件照常记下：回来时进度条在最新位置', async () => {
    const pending = deferred<PushResult[]>();
    services.pushArthas.mockReturnValue(pending.promise);
    const wrapper = await mountPanel();
    await wrapper.find('#arthas-push').trigger('click');
    wrapper.unmount();

    // 人不在本页时宿主推来的进度不能丢
    emitPushProgress('s1', 13);
    const again = await mountPanel();
    expect(again.find('.arthas-progress').text()).toContain('69%');

    pending.resolve([]);
    await flushPromises();
    again.unmount();
  });
});

describe('Arthas 页改选要推送的包', () => {
  it('换一个包版本后，上一轮的推送结果徽标清掉', async () => {
    services.pushArthas.mockResolvedValue(MIXED_RESULTS);
    const wrapper = await mountPanel();
    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.push-result')).toHaveLength(2);

    const radios = wrapper.findAll('input[name="arthas-package"]');
    const newer = radios.find((item) => (item.element as HTMLInputElement).value === '4.3.6');
    await newer!.setValue(true);
    await flushPromises();

    expect(wrapper.findAll('.push-result')).toHaveLength(0);
    expect(wrapper.text()).toContain('推送版本 4.3.6');
    wrapper.unmount();
  });
});
