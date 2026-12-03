/**
 * @file 应用入口集成测试：装上假宿主后挂载 App.vue，窗口高度、顶栏与内容区符合界面壳的约定
 *
 * 断言只依赖骨架的结构，不依赖各页根组件的占位文字：各页组替换自己的空壳后，这里依然成立。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import App from '../../src/App.vue';
import { DEFAULT_MOCK_OPTIONS } from '../../src/dev/mock-config';
import { installMockHost, type MockHost } from '../../src/dev/mock-host';
import { TABS } from '../../src/composables/useNav';

let host: MockHost;
let wrapper: VueWrapper | undefined;

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  host = installMockHost(DEFAULT_MOCK_OPTIONS);
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  window.services = undefined;
  window.utools = undefined;
  vi.restoreAllMocks();
});

describe('应用壳与假宿主', () => {
  it('进入时调用 setExpendHeight(660)，且只调用一次', () => {
    const spy = vi.spyOn(host.utools, 'setExpendHeight');
    wrapper = mount(App, { attachTo: document.body });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(660);
  });

  it('顶栏：标题、五个页签、右侧容器；内容区只挂载当前页签', async () => {
    wrapper = mount(App, { attachTo: document.body });
    const mounted = wrapper;
    expect(mounted.find('.toolbar .title').text()).toBe('Java 热更新');
    expect(mounted.findAll('.toolbar nav.tabs .tab').map((tab) => tab.text())).toEqual(TABS.map((item) => item.label));
    // 顶栏右侧容器由页根组件用 Teleport 放按钮（骨架阶段还没有按钮，容器本身必须在）
    expect(mounted.find('.toolbar .toolbar-right').exists()).toBe(true);

    // 内容区里只有当前页根组件（一个 .panel），其它页签的内容不在文档里
    // 页根组件是动态导入的，要等它加载完才挂到内容区
    await vi.waitFor(() => expect(mounted.find('.content .panel').exists()).toBe(true));
    const content = mounted.find('.content');
    expect(content.element.children).toHaveLength(1);

    const tabs = mounted.findAll('.toolbar nav.tabs .tab');
    for (const [index, item] of TABS.entries()) {
      await tabs[index].trigger('click');
      await vi.waitFor(() => expect(mounted.find('.content .panel').exists()).toBe(true));
      expect(content.element.children).toHaveLength(1);
      expect(tabs.filter((tab) => tab.classes().includes('active')).map((tab) => tab.text())).toEqual([item.label]);
    }
  });
});
