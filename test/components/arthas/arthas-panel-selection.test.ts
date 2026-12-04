/**
 * @file Arthas 页的勾选状态与生产环境确认：勾选不能被静默重置、推生产机前要确认
 *
 * 这两条是安全相关的：勾选被重置会让「推送到生产机」变成一次误点。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { useNav } from '../../../src/composables/useNav';
import {
  installServices,
  isChecked,
  mountPanel,
  PROD_SERVER,
  SERVERS,
  setupHost,
  type ServicesMock,
} from './arthas-test-helpers';

let services: ServicesMock;

beforeEach(() => {
  services = installServices();
  setupHost();
});

describe('Arthas 页的勾选状态', () => {
  it('从服务器页预选进来后，点顶栏当前页签不会把勾选重置成全选', async () => {
    useNav().goTo('arthas', { preselectServerIds: ['s2'] });
    const wrapper = await mountPanel();

    // 预选只勾 s2
    let checkboxes = wrapper.findAll('.push-row input[type="checkbox"]');
    expect(checkboxes.filter((item) => isChecked(item))).toHaveLength(1);
    expect(isChecked(checkboxes[1])).toBe(true);

    // 顶栏点当前页签就是 goTo('arthas', {})：导航参数被清空
    useNav().goTo('arthas', {});
    await flushPromises();

    checkboxes = wrapper.findAll('.push-row input[type="checkbox"]');
    expect(checkboxes.filter((item) => isChecked(item))).toHaveLength(1);
    expect(isChecked(checkboxes[1])).toBe(true);
    wrapper.unmount();
  });

  it('手动取消勾选后，离开页面再回来也不会被重新勾上', async () => {
    const wrapper = await mountPanel();

    await wrapper.findAll('.push-row input[type="checkbox"]')[1].setValue(false);
    expect(wrapper.findAll('.push-row input[type="checkbox"]').filter((item) => isChecked(item))).toHaveLength(1);
    wrapper.unmount();

    const again = await mountPanel();
    const checkboxes = again.findAll('.push-row input[type="checkbox"]');
    expect(checkboxes.filter((item) => isChecked(item))).toHaveLength(1);
    expect(isChecked(checkboxes[1])).toBe(false);
    again.unmount();
  });
});

describe('Arthas 页的推送前确认', () => {
  it('推送目标里有开了提交前对比的服务器时先弹确认框，确认后才推送', async () => {
    setupHost([...SERVERS, PROD_SERVER]);
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    // 确认框在，宿主还没收到推送请求
    expect(wrapper.find('.dialog').exists()).toBe(true);
    expect(wrapper.find('.dialog').text()).toContain('192.168.1.103');
    expect(services.pushArthas).not.toHaveBeenCalled();

    await wrapper.find('.dialog .btn.primary').trigger('click');
    await flushPromises();

    expect(services.pushArthas).toHaveBeenCalledTimes(1);
    const [, targets] = services.pushArthas.mock.calls[0] as [string, { id: string }[]];
    expect(targets.map((item) => item.id)).toContain('prod');
    wrapper.unmount();
  });

  it('取消确认框就不推送', async () => {
    setupHost([...SERVERS, PROD_SERVER]);
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();
    await wrapper.findAll('.dialog .btn-group .btn')[0].trigger('click');
    await flushPromises();

    expect(wrapper.find('.dialog').exists()).toBe(false);
    expect(services.pushArthas).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('目标里没有需要确认的服务器时直接推送，不弹确认框', async () => {
    const wrapper = await mountPanel();

    await wrapper.find('#arthas-push').trigger('click');
    await flushPromises();

    expect(wrapper.find('.dialog').exists()).toBe(false);
    expect(services.pushArthas).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('需要先确认的服务器：行上不挂徽标（服务器页签已经标过），推送区说明白在哪确认', async () => {
    setupHost([...SERVERS, PROD_SERVER]);
    const wrapper = await mountPanel();

    // 行上不再重复标记
    expect(wrapper.findAll('.push-row')[2].text()).not.toContain('需确认');
    // 但推送区说清楚：点「推送并安装」会先弹确认框
    expect(wrapper.find('.form-hint').text()).toContain('会先弹确认框');
    wrapper.unmount();
  });
});
