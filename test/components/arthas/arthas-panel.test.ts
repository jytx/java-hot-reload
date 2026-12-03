/**
 * @file Arthas 页的组件测试：包库、版本建议、下载后刷新、推送计划与结果、探测失败
 *
 * 勾选状态、预选与生产环境确认在 arthas-panel-selection.test.ts 里（那边共用同一套夹具）；
 * 进行中状态常驻与改选包在 arthas-panel-progress.test.ts 里。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { useNav } from '../../../src/composables/useNav';
import {
  ENVS,
  installServices,
  isChecked,
  makeEnv,
  mountPanel,
  setupHost,
  type ServicesMock,
} from './arthas-test-helpers';

let services: ServicesMock;

beforeEach(() => {
  services = installServices();
  setupHost();
});

describe('Arthas 页的本地包库', () => {
  it('列出包库里已下载的完整包，并默认选中下载时间最新的那个', async () => {
    const wrapper = await mountPanel();

    const rows = wrapper.findAll('.pkg');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('3.7.3');
    expect(rows[0].text()).toContain('18.9 MB');
    expect(rows[1].text()).toContain('4.3.6');

    // 默认选中 3.7.3（下载时间最新）
    const checked = wrapper.findAll('input[name="arthas-package"]').filter((item) => isChecked(item));
    expect(checked).toHaveLength(1);
    expect((checked[0].element as HTMLInputElement).value).toBe('3.7.3');
    wrapper.unmount();
  });

  it('点「打开目录」调用宿主的 openDataDir', async () => {
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-open-dir').trigger('click');

    expect(services.openDataDir).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});

describe('Arthas 页的三块区域', () => {
  it('下载区、本地包库、推送区都在', async () => {
    const wrapper = await mountPanel();

    expect(wrapper.find('#arthas-version').exists()).toBe(true);
    expect(wrapper.findAll('.pkg').length).toBeGreaterThan(0);
    expect(wrapper.findAll('.push-row').length).toBe(2);
    wrapper.unmount();
  });

  it('建议的版本与 boot jar 的大版本一致，不是官方列表里最大的那个', async () => {
    // 两台机器都没装 Arthas：默认版本要从官方列表里挑一个 3.x 的（boot 是 3.x）
    services.probe.mockImplementation(async () => ({
      ok: true,
      processes: [],
      env: makeEnv([]),
    }));
    const wrapper = await mountPanel();
    await flushPromises();

    // 官方列表里最新的是 4.3.6，但 boot 是 3.x → 默认应当是 3.x 里最新的 3.7.3
    expect((wrapper.find('#arthas-version').element as HTMLInputElement).value).toBe('3.7.3');
    wrapper.unmount();
  });
});

describe('Arthas 页的下载', () => {
  it('下载完成后重新读一次本地包库', async () => {
    const wrapper = await mountPanel();
    expect(services.listLocalPackages).toHaveBeenCalledTimes(1);

    await wrapper.find('#arthas-version').setValue('3.7.3');
    await wrapper.find('#arthas-download').trigger('click');
    await flushPromises();

    expect(services.listLocalPackages).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });
});

describe('Arthas 页的推送安装', () => {
  it('每台服务器显示已装版本与将采取的动作', async () => {
    const wrapper = await mountPanel();

    const rows = wrapper.findAll('.push-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('192.168.1.101');
    expect(rows[0].text()).toContain('已装 3.7.3，将跳过');
    expect(rows[1].text()).toContain('未安装（boot 为 3.x），将安装 3.7.3');
    wrapper.unmount();
  });

  it('默认勾选全部服务器，推送时把选中的服务器与版本传给宿主', async () => {
    const wrapper = await mountPanel();

    const checkboxes = wrapper.findAll('.push-row input[type="checkbox"]');
    expect(checkboxes.filter((item) => isChecked(item))).toHaveLength(2);

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    expect(services.pushArthas).toHaveBeenCalledTimes(1);
    const [version, targets] = services.pushArthas.mock.calls[0] as [string, { id: string }[]];
    expect(version).toBe('3.7.3');
    expect(targets.map((item) => item.id)).toEqual(['s1', 's2']);
    wrapper.unmount();
  });

  it('取消勾选某台服务器后不再推送到它', async () => {
    const wrapper = await mountPanel();

    await wrapper.findAll('.push-row input[type="checkbox"]')[1].setValue(false);
    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    const [, targets] = services.pushArthas.mock.calls[0] as [string, { id: string }[]];
    expect(targets.map((item) => item.id)).toEqual(['s1']);
    wrapper.unmount();
  });

  it('推送结果逐台显示', async () => {
    services.pushArthas.mockResolvedValue([
      { serverId: 's1', ok: true, skipped: true, error: null },
      { serverId: 's2', ok: false, skipped: false, error: '解压失败：没有 unzip 也没有 jar' },
    ]);
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('已跳过');
    expect(wrapper.text()).toContain('失败');
    expect(wrapper.text()).toContain('解压失败：没有 unzip 也没有 jar');
    wrapper.unmount();
  });

  it('一个都没勾时不给宿主发请求，页面上说明原因', async () => {
    const wrapper = await mountPanel();

    await wrapper.findAll('.push-row input[type="checkbox"]')[0].setValue(false);
    await wrapper.findAll('.push-row input[type="checkbox"]')[1].setValue(false);
    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    expect(services.pushArthas).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('至少勾选一台服务器');
    wrapper.unmount();
  });

  it('有服务器推送失败时不说「推送安装完成」，并说明几台失败', async () => {
    services.pushArthas.mockResolvedValue([
      { serverId: 's1', ok: true, skipped: true, error: null },
      { serverId: 's2', ok: false, skipped: false, error: '解压失败：没有 unzip 也没有 jar' },
    ]);
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    // 轻提示与红字都不能说「完成」
    expect(wrapper.text()).not.toContain('推送安装完成');
    expect(wrapper.text()).toContain('推送完成，但有 1 台失败');
    // 失败原因逐台给出
    expect(wrapper.text()).toContain('解压失败：没有 unzip 也没有 jar');
    wrapper.unmount();
  });

  it('全部推送成功时照旧提示「推送安装完成」', async () => {
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('推送安装完成');
    wrapper.unmount();
  });

  it('全部推送失败时说明一台都没装上', async () => {
    services.pushArthas.mockResolvedValue([
      { serverId: 's1', ok: false, skipped: false, error: '连接超时' },
      { serverId: 's2', ok: false, skipped: false, error: '连接超时' },
    ]);
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    expect(wrapper.text()).not.toContain('推送安装完成');
    expect(wrapper.text()).toContain('推送失败：2 台都没装上');
    wrapper.unmount();
  });

  it('库装上了但 boot jar 是另一个大版本时，推送结束要说明热更新仍会失败', async () => {
    const wrapper = await mountPanel();
    // 选 4.3.6 的包：这些机器的 boot jar 是 3.x，大版本对不上
    const radios = wrapper.findAll('input[name="arthas-package"]');
    const newer = radios.find((item) => (item.element as HTMLInputElement).value === '4.3.6');
    await newer!.setValue(true);
    await flushPromises();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    const notice = wrapper.find('[data-role="push-notice"]');
    expect(notice.exists()).toBe(true);
    expect(notice.text()).toContain('热更新仍会失败');
    expect(notice.text()).toContain('4.3.6');
    wrapper.unmount();
  });

  it('boot jar 与库同大版本时不显示那条提醒', async () => {
    const wrapper = await mountPanel();
    // 默认选中的 3.7.3 与 boot jar 的 3.x 一致

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-role="push-notice"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('推送安装完成');
    wrapper.unmount();
  });
});

describe('Arthas 页的探测失败', () => {
  it('探测失败的服务器显示探测失败的原因，不冒充「未安装，将安装」', async () => {
    services.probe.mockImplementation(async (server: { id: string }) =>
      server.id === 's2'
        ? { ok: false, error: '连接 192.168.1.102:22 超时' }
        : { ok: true, processes: [], env: ENVS[server.id] },
    );
    const wrapper = await mountPanel();

    const rows = wrapper.findAll('.push-row');
    expect(rows[1].text()).toContain('探测失败');
    expect(rows[1].text()).toContain('连接 192.168.1.102:22 超时');
    expect(rows[1].text()).not.toContain('未安装');
    wrapper.unmount();
  });
});

describe('Arthas 页的导航参数', () => {
  it('服务器页带预选进来时只勾预选的那几台', async () => {
    useNav().goTo('arthas', { preselectServerIds: ['s2'] });
    const wrapper = await mountPanel();

    const checkboxes = wrapper.findAll('.push-row input[type="checkbox"]');
    expect(isChecked(checkboxes[0])).toBe(false);
    expect(isChecked(checkboxes[1])).toBe(true);
    wrapper.unmount();
  });

  it('没有预选时勾选全部服务器', async () => {
    const wrapper = await mountPanel();

    const checkboxes = wrapper.findAll('.push-row input[type="checkbox"]');
    expect(checkboxes.filter((item) => isChecked(item))).toHaveLength(2);
    wrapper.unmount();
  });
});
