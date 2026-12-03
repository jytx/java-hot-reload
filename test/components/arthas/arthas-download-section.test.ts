/**
 * @file 下载区的测试：版本下拉的选项、下载参数、错误提示
 *
 * 只测下载区组件本身：版本下拉的数据来自官方版本接口（过滤排序在 core/arthas-versions），
 * 进度事件与「下载中切走页签」的用例在 arthas-download-progress.test.ts。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ArthasDownloadSection from '../../../src/components/arthas/ArthasDownloadSection.vue';
import { resetArthasPageState, useArthasPageState } from '../../../src/components/arthas/arthas-page-state';
import type { HostServices } from '../../../src/types/host';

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

describe('下载区的版本列表', () => {
  it('过滤掉非 x.y.z 的，并从新到旧排', async () => {
    services.listArthasVersions.mockResolvedValue({
      ok: true,
      versions: ['3.7.3', '4.3.6', 'master', '3.8.0-beta', '4.3.5'],
      error: null,
    });
    const wrapper = await mountSection();

    const options = wrapper.findAll('#arthas-version option');
    // 最后一项是「手动输入版本号…」，不属于官方版本列表
    expect(options.slice(0, -1).map((item) => item.attributes('value'))).toEqual([
      '4.3.6',
      '4.3.5',
      '3.7.3',
    ]);
    expect(options[options.length - 1]?.text()).toBe('手动输入版本号…');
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
    expect((wrapper.find('#arthas-version').element as HTMLSelectElement).value).toBe('');
    wrapper.unmount();
  });

  it('有建议版本时用它预填', async () => {
    const wrapper = mount(ArthasDownloadSection, {
      props: { suggestedVersion: '3.6.0' },
    });
    await flushPromises();

    expect((wrapper.find('#arthas-version').element as HTMLSelectElement).value).toBe('3.6.0');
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

  it('当前版本不在官方列表里时（用户手填过），下拉里要有它，否则框会显示成空白', async () => {
    services.listArthasVersions.mockResolvedValue({ ok: true, versions: ['4.3.6', '3.7.3'], error: null });
    const wrapper = await mountSection();

    // 先手填一个官方列表里没有的版本
    await wrapper.find('#arthas-version').setValue('__manual__');
    await wrapper.find('#arthas-version-manual').setValue('3.7.9');
    await wrapper.find('.arthas-manual-row .btn').trigger('click');
    await flushPromises();

    const options = wrapper.findAll('#arthas-version option').map((item) => item.attributes('value'));
    expect(options).toContain('3.7.9');
    expect((wrapper.find('#arthas-version').element as HTMLSelectElement).value).toBe('3.7.9');
    wrapper.unmount();
  });
});

describe('下载区的下载动作', () => {
  it('把版本、镜像与代理传给宿主', async () => {
    const wrapper = await mountSection();

    // 版本下拉里没有 3.7.2，走手填那条路
    await wrapper.find('#arthas-version').setValue('__manual__');
    await wrapper.find('#arthas-version-manual').setValue('3.7.2');
    await wrapper.find('#arthas-mirror').setValue('center');
    await wrapper.find('#arthas-use-proxy').setValue(false);
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.downloadArthas).toHaveBeenCalledWith('3.7.2', 'center', null);
    wrapper.unmount();
  });

  it('从下拉里选一个官方版本时，选中的就是下载的版本', async () => {
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.downloadArthas).toHaveBeenCalledWith('3.7.3', 'aliyun', 'http://127.0.0.1:7890');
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

  it('手填的版本号点下载时生效', async () => {
    const wrapper = await mountSection();

    // 下拉里选「手动输入版本号…」，再填一个官方列表里没有的版本
    await wrapper.find('#arthas-version').setValue('__manual__');
    await wrapper.find('#arthas-version-manual').setValue('3.6.1');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.downloadArthas).toHaveBeenCalledWith('3.6.1', 'aliyun', 'http://127.0.0.1:7890');
    wrapper.unmount();
  });

  it('手填的版本号格式不对时不下载，页面上给出原因', async () => {
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('__manual__');
    await wrapper.find('#arthas-version-manual').setValue('3.7');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.downloadArthas).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('版本号格式不对');
    wrapper.unmount();
  });

  it('版本号不是 x.y.z 时不下载，页面上给出原因', async () => {
    const wrapper = await mountSection();

    await wrapper.find('#arthas-version').setValue('__manual__');
    await wrapper.find('#arthas-version-manual').setValue('3.7');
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
