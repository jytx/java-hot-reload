/**
 * @file 下载区的测试：版本列表的过滤排序、下载参数、hr:download 进度事件、错误提示、进行中状态常驻
 *
 * 只测下载区组件本身：版本下拉的数据来自官方版本接口（过滤排序在 core/arthas-versions），
 * 进度由 preload 经 hr:download 事件推送（stage 为 download）。
 * 是否在下载、进度放在模块级状态里（arthas-page-state.ts），所以切走页签再回来还在（评审问题 M14）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  const wrapper = mount(ArthasDownloadSection, {
    props: { suggestedVersion: '' },
  });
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

beforeEach(() => {
  resetArthasPageState();
  services = {
    listArthasVersions: vi.fn().mockResolvedValue({ ok: true, versions: ['4.3.6', '3.7.3'], error: null }),
    downloadArthas: vi.fn().mockResolvedValue({ ok: true, path: '/tmp/arthas.zip', error: null }),
  };
  window.services = services as unknown as HostServices;
});

afterEach(() => {
  resetArthasPageState();
});

/** 下载的结果：成功带路径，失败带原因 */
type DownloadOutcome = { ok: true; path: string; error: null } | { ok: false; path: ''; error: string };

/** 让下载一直挂着，直到测试手动结束它 */
const holdDownload = (): { readonly finish: (outcome: DownloadOutcome) => void } => {
  const pending = deferred<DownloadOutcome>();
  services.downloadArthas.mockReturnValue(pending.promise);
  return { finish: pending.resolve };
};

describe('下载区的版本列表', () => {
  it('过滤掉非 x.y.z 的，并从新到旧排', async () => {
    services.listArthasVersions.mockResolvedValue({
      ok: true,
      versions: ['3.7.3', '4.3.6', 'master', '3.8.0-beta', '4.3.5'],
      error: null,
    });
    const wrapper = await mountSection();

    const options = wrapper.findAll('#arthas-version-options option');
    expect(options.map((item) => item.attributes('value'))).toEqual(['4.3.6', '4.3.5', '3.7.3']);
    wrapper.unmount();
  });

  it('拿不到版本列表时给出错误提示，页面照常可用', async () => {
    services.listArthasVersions.mockResolvedValue({ ok: false, versions: [], error: '连不上官网' });
    const wrapper = await mountSection();

    expect(wrapper.text()).toContain('连不上官网');
    expect(wrapper.find('#arthas-download').exists()).toBe(true);
    wrapper.unmount();
  });

  it('没有建议版本时输入框先留空，等页根探测完服务器再补', async () => {
    services.listArthasVersions.mockResolvedValue({ ok: true, versions: ['4.3.6', '3.7.3', '3.6.0'], error: null });
    const wrapper = mount(ArthasDownloadSection, {
      props: { suggestedVersion: '' },
    });
    await flushPromises();

    // 不能自己取「列表里最大的一个」：那可能是另一个大版本的包（3.x 的 boot 只认 3.x 的库）
    expect((wrapper.find('#arthas-version').element as HTMLInputElement).value).toBe('');
    wrapper.unmount();
  });

  it('有建议版本时用它预填', async () => {
    const wrapper = mount(ArthasDownloadSection, {
      props: { suggestedVersion: '3.6.0' },
    });
    await flushPromises();

    expect((wrapper.find('#arthas-version').element as HTMLInputElement).value).toBe('3.6.0');
    wrapper.unmount();
  });

  it('版本列表拿到后交给页根：页根要拿它算与 boot 大版本一致的默认版本', async () => {
    const wrapper = mount(ArthasDownloadSection, {
      props: { suggestedVersion: '' },
    });
    await flushPromises();

    const emitted = wrapper.emitted('versions-loaded');
    expect(emitted).toHaveLength(1);
    expect(emitted?.[0][0]).toEqual(['4.3.6', '3.7.3']);
    wrapper.unmount();
  });
});

describe('下载区的下载动作', () => {
  it('把版本、镜像与代理传给宿主', async () => {
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('3.7.2');
    await wrapper.find('#arthas-mirror').setValue('center');
    await wrapper.find('#arthas-use-proxy').setValue(false);
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.downloadArthas).toHaveBeenCalledWith('3.7.2', 'center', null);
    wrapper.unmount();
  });

  it('用了代理时把代理地址传给宿主', async () => {
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-proxy').setValue('http://127.0.0.1:7891');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.downloadArthas).toHaveBeenCalledWith('3.7.3', 'aliyun', 'http://127.0.0.1:7891');
    wrapper.unmount();
  });

  it('版本号不是 x.y.z 时不下载，页面上给出原因', async () => {
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('3.7');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.downloadArthas).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('版本号格式不对');
    wrapper.unmount();
  });

  it('下载失败时显示宿主给的原因', async () => {
    services.downloadArthas.mockResolvedValue({ ok: false, path: '', error: '镜像全部失败' });
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('镜像全部失败');
    wrapper.unmount();
  });

  it('下载成功时计一次完成：页根盯着它刷新本地包库', async () => {
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(useArthasPageState().download.completedCount.value).toBe(1);
    expect(useArthasPageState().download.running.value).toBe(false);
    wrapper.unmount();
  });

  it('下载失败时不计完成', async () => {
    services.downloadArthas.mockResolvedValue({ ok: false, path: '', error: '镜像全部失败' });
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(useArthasPageState().download.completedCount.value).toBe(0);
    expect(useArthasPageState().download.error.value).toBe('镜像全部失败');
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
