/**
 * @file 下载区的进度与「进行中」状态测试
 *
 * 两件事：
 * 1. 进度条由 preload 经 hr:download 事件推送（stage 为 download），渲染层只订阅不轮询，
 *    所以直接派发事件来验：事件到 → 进度条出现并走到正确的百分比；
 * 2. 下载进行中切走页签：下载区被卸载重建，但状态在模块级（arthas-page-state.ts），
 *    回来时按钮还是「下载中…」、进度条还在（评审问题 M14）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ArthasDownloadSection from '../../../src/components/arthas/ArthasDownloadSection.vue';
import { resetArthasPageState, useArthasPageState } from '../../../src/components/arthas/arthas-page-state';
import type { HostServices } from '../../../src/types/host';
import type { DownloadEvent } from '../../../src/types/run';
import { deferred } from '../../helpers';

/** 假宿主的服务能力 */
interface ServicesMock {
  listArthasVersions: ReturnType<typeof vi.fn>;
  downloadArthas: ReturnType<typeof vi.fn>;
}

let services: ServicesMock;

/**
 * 挂载下载区并等版本列表加载完
 * @returns 组件包装器
 */
const mountSection = async (): Promise<VueWrapper> => {
  const wrapper = mount(ArthasDownloadSection, { props: { suggestedVersion: '' } });
  await flushPromises();
  return wrapper;
};

/**
 * 推一条 hr:download 进度事件（与 preload 的 event-bridge 同形）
 * @param detail - 事件内容
 */
const emitDownload = (detail: DownloadEvent): void => {
  document.dispatchEvent(new CustomEvent<DownloadEvent>('hr:download', { detail }));
};

/** 构造一条本机下载的进度事件 */
const downloadProgress = (received: number, total: number, done: boolean): DownloadEvent => ({
  version: '3.7.3',
  received,
  total,
  done,
  error: null,
  stage: 'download',
  serverId: null,
  serverName: null,
  mirror: 'aliyun',
});

/** 下载的结果：成功带路径，失败带原因 */
type DownloadOutcome = { ok: true; path: string; error: null } | { ok: false; path: ''; error: string };

/**
 * 让下载一直挂着，直到测试手动结束它
 * @returns 结束下载的函数
 */
const holdDownload = (): { readonly finish: (outcome: DownloadOutcome) => void } => {
  const pending = deferred<DownloadOutcome>();
  services.downloadArthas.mockReturnValue(pending.promise);
  return { finish: pending.resolve };
};

beforeEach(() => {
  resetArthasPageState();
  services = {
    listArthasVersions: vi.fn().mockResolvedValue({ ok: true, versions: ['4.3.6', '3.7.3'], error: null }),
    downloadArthas: vi.fn().mockResolvedValue({ ok: true, path: '/tmp/arthas.zip', error: null }),
  };
  window.services = services as unknown as HostServices;
});

describe('下载区的进度', () => {
  it('hr:download 事件推进进度条', async () => {
    const wrapper = await mountSection();
    expect(wrapper.find('.progress-line').exists()).toBe(false);

    emitDownload(downloadProgress(11.7 * 1024 * 1024, 18.9 * 1024 * 1024, false));
    await flushPromises();

    const line = wrapper.find('.progress-line');
    expect(line.exists()).toBe(true);
    expect(line.text()).toContain('62%');
    expect(line.text()).toContain('11.7 / 18.9 MB');
    wrapper.unmount();
  });

  it('推送阶段的事件不影响本机下载的进度', async () => {
    const wrapper = await mountSection();

    emitDownload({
      version: '3.7.3',
      received: 100,
      total: 200,
      done: false,
      error: null,
      stage: 'push',
      serverId: 'srv-1',
      serverName: '192.168.1.101',
      mirror: null,
    });
    await flushPromises();

    expect(wrapper.find('.progress-line').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe('下载进行中切走页签', () => {
  it('下载区卸载再挂载：按钮仍是「下载中…」、进度条还在', async () => {
    const pending = holdDownload();
    const wrapper = await mountSection();
    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-download').trigger('click');
    emitDownload(downloadProgress(9.45 * 1024 * 1024, 18.9 * 1024 * 1024, false));
    await flushPromises();
    expect(wrapper.find('#arthas-download').text()).toBe('下载中…');

    // 切到别的页签：下载区被卸载，宿主那边的下载还在跑，又推进了一截
    wrapper.unmount();
    emitDownload(downloadProgress(14.2 * 1024 * 1024, 18.9 * 1024 * 1024, false));

    const again = await mountSection();
    expect(again.find('#arthas-download').text()).toBe('下载中…');
    expect(again.find('#arthas-download').attributes('disabled')).toBeDefined();
    expect(again.find('.progress-line').text()).toContain('75%');
    pending.finish({ ok: true, path: '/tmp/arthas.zip', error: null });
    await flushPromises();
    again.unmount();
  });

  it('下载区卸载后下载才结束：结果照样落定，回到页面能看到失败原因', async () => {
    const pending = holdDownload();
    const wrapper = await mountSection();
    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-download').trigger('click');
    wrapper.unmount();

    pending.finish({ ok: false, path: '', error: '镜像全部失败' });
    await flushPromises();

    const again = await mountSection();
    expect(again.find('#arthas-download').text()).toBe('下载');
    expect(again.text()).toContain('镜像全部失败');
    expect(useArthasPageState().download.completedCount.value).toBe(0);
    again.unmount();
  });
});
