/**
 * @file 项目页组件测试：卡片列表、编辑入口、删除二次确认、新增入口、保存落库
 *
 * 组件依赖共享状态 useConfig 与宿主能力，测试里用内存版 dbStorage 与假的 window.services 顶上。
 * 顶栏右侧容器（.toolbar-right）是 Teleport 的落点，测试里要先把它放进 document.body。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ProjectsPanel from '../../../src/components/project/ProjectsPanel.vue';
import { STORAGE_KEYS } from '../../../src/core/storage';
import { useConfig } from '../../../src/composables/useConfig';
import { useToast } from '../../../src/composables/useToast';
import { installDbStorageMock, makeModule, makeProject, makeServer, type DbStorageMock } from '../../helpers';

let mock: DbStorageMock;
let host: HTMLElement;
let toolbar: HTMLElement;

/** 预置的项目：一个模块，部署到 s1 */
const PROJECT = makeProject({
  id: 'p1',
  name: 'DemoProject',
  rootPath: '/Users/dev/code/demo-project',
  mvnPath: '/opt/maven/bin/mvn',
  javaHome: '/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home',
  modules: [makeModule({ moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1'] })],
});

beforeEach(() => {
  mock = installDbStorageMock();
  mock.storage.set(STORAGE_KEYS.servers, JSON.stringify([makeServer({ id: 's1', name: '192.168.1.101' })]));
  mock.storage.set(STORAGE_KEYS.projects, JSON.stringify([PROJECT]));
  useConfig().reload();
  // Teleport 的落点：顶栏右侧容器
  toolbar = document.createElement('div');
  toolbar.className = 'toolbar-right';
  document.body.appendChild(toolbar);
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  useToast().hide();
  document.body.innerHTML = '';
});

describe('项目列表', () => {
  it('卡片显示名称、根目录、编译配置与模块绑定', () => {
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    const text = wrapper.text();
    expect(text).toContain('DemoProject');
    expect(text).toContain('/Users/dev/code/demo-project');
    expect(text).toContain('/opt/maven/bin/mvn');
    expect(text).toContain('zulu-8');
    expect(text).toContain('-o -Dcheckstyle.skip=true -q');
    expect(text).toContain('demo-order');
    expect(text).toContain('java.*demo-order');
    expect(text).toContain('192.168.1.101');
    wrapper.unmount();
  });

  it('一个项目都没有时给出引导', () => {
    mock.storage.set(STORAGE_KEYS.projects, JSON.stringify([]));
    useConfig().reload();
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    expect(wrapper.find('.card.center').exists()).toBe(true);
    expect(wrapper.text()).toContain('还没有项目');
    wrapper.unmount();
  });
});

describe('新增与编辑', () => {
  it('顶栏右侧的「＋ 新增项目」按钮打开空表单', async () => {
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    const button = toolbar.querySelector('[data-action="add-project"]');
    expect(button).not.toBeNull();
    (button as HTMLButtonElement).click();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.form-title').text()).toContain('新增项目');
    expect((wrapper.find('[data-field="name"]').element as HTMLInputElement).value).toBe('');
    wrapper.unmount();
  });

  it('编辑打开表单并带出原值，取消后回到列表', async () => {
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    await wrapper.find('[data-action="edit-project"]').trigger('click');
    expect(wrapper.find('.form-title').text()).toContain('编辑：DemoProject');
    expect((wrapper.find('[data-field="name"]').element as HTMLInputElement).value).toBe('DemoProject');
    expect((wrapper.find('[data-field="rootPath"]').element as HTMLInputElement).value).toBe('/Users/dev/code/demo-project');
    await wrapper.find('[data-action="cancel"]').trigger('click');
    expect(wrapper.find('.form-title').exists()).toBe(false);
    expect(wrapper.findAll('.project-card')).toHaveLength(1);
    wrapper.unmount();
  });

  it('表单保存后列表与库里都是新值', async () => {
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    await wrapper.find('[data-action="edit-project"]').trigger('click');
    await wrapper.find('[data-field="name"]').setValue('DemoProject 主工程');
    await wrapper.find('[data-action="save"]').trigger('click');
    expect(wrapper.findAll('.project-card')).toHaveLength(1);
    expect(wrapper.text()).toContain('DemoProject 主工程');
    const saved = JSON.parse(String(mock.storage.get(STORAGE_KEYS.projects)));
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe('DemoProject 主工程');
    wrapper.unmount();
  });

  it('编辑后取消：已保存的项目不变', async () => {
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    await wrapper.find('[data-action="edit-project"]').trigger('click');
    await wrapper.find('[data-field="name"]').setValue('改名了');
    await wrapper.find('[data-action="cancel"]').trigger('click');
    expect(useConfig().projects.value[0]?.name).toBe('DemoProject');
    expect(JSON.parse(String(mock.storage.get(STORAGE_KEYS.projects)))[0].name).toBe('DemoProject');
    wrapper.unmount();
  });

  it('落库失败时表单不关闭，并给出提示', async () => {
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    await wrapper.find('[data-action="edit-project"]').trigger('click');
    mock.utools.dbStorage.setItem = vi.fn(() => {
      throw new Error('disk full');
    });
    await wrapper.find('[data-action="save"]').trigger('click');
    // 表单还开着，用户改的东西没丢
    expect(wrapper.find('.form-title').exists()).toBe(true);
    expect(wrapper.find('.toast').text()).toContain('保存失败');
    wrapper.unmount();
  });
});

describe('删除二次确认', () => {
  it('打开删除确认前清除上一次操作的 toast', async () => {
    useToast().show('项目已添加');
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    expect(wrapper.find('.toast').exists()).toBe(true);

    await wrapper.find('[data-action="delete-project"]').trigger('click');

    expect(wrapper.find('.dialog').exists()).toBe(true);
    expect(wrapper.find('.toast').exists()).toBe(false);
    wrapper.unmount();
  });

  it('先弹确认框，取消后项目还在，确认后项目从列表与库里消失', async () => {
    const wrapper = mount(ProjectsPanel, { attachTo: host });
    await wrapper.find('[data-action="delete-project"]').trigger('click');
    expect(wrapper.find('.dialog').exists()).toBe(true);
    expect(wrapper.find('.dlg-text').text()).toContain('DemoProject');

    // 取消：项目还在
    await wrapper.find('.dialog .btn:not(.danger)').trigger('click');
    expect(wrapper.find('.dialog').exists()).toBe(false);
    expect(useConfig().projects.value).toHaveLength(1);

    // 确认：项目被删掉并落库
    await wrapper.find('[data-action="delete-project"]').trigger('click');
    await wrapper.find('.dialog .btn.danger').trigger('click');
    expect(useConfig().projects.value).toHaveLength(0);
    expect(JSON.parse(String(mock.storage.get(STORAGE_KEYS.projects)))).toHaveLength(0);
    expect(wrapper.findAll('.project-card')).toHaveLength(0);
    wrapper.unmount();
  });
});
