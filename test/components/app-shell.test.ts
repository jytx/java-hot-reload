/**
 * @file 应用页签壳测试：五个页签的渲染顺序、默认页签、点击切换、顶栏右侧容器的存在
 *
 * 断言只依赖骨架的结构（页签数量与顺序、内容区只挂一个页根组件、.panel 存在），
 * 不依赖各页根组件的占位文字：各页组替换自己的空壳后，这里依然成立。
 *
 * 关于 Teleport 的 defer：单测环境（happy-dom）不支持 Teleport 的 defer 语义，
 * 「目标容器与页根组件在同一次挂载里时必须带 defer」这条只有真实浏览器能验证，
 * 由 scripts/ui-check.sh 的界面走查负责（见 test/ui/ 下的场景）。本文件只做静态检查：
 * 页根组件的指引与示例里必须写明 defer。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import App from '../../src/App.vue';
import { TABS } from '../../src/composables/useNav';

const mountApp = (): VueWrapper => mount(App, { attachTo: document.body });

/** 等动态导入的页根组件加载完并挂到内容区 */
const waitPanel = (wrapper: VueWrapper): Promise<void> =>
  vi.waitFor(() => expect(wrapper.find('.content .panel').exists()).toBe(true));

/**
 * 读插件目录下的一个源文件（路径相对插件根目录）
 * 用 process.cwd() 拼路径而不是 new URL(…, import.meta.url)：后者会被 Vite 当成静态资源引用而改写，
 * 在测试里拿到的不是 file: 协议，fileURLToPath 会直接报错
 */
const readSource = (relativePath: string): string =>
  readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

describe('App 页签壳', () => {
  it('按 TABS 的顺序渲染五个页签，默认停在热更新页', async () => {
    const wrapper = mountApp();
    const tabs = wrapper.findAll('nav.tabs .tab');
    expect(tabs.map((tab) => tab.text())).toEqual(TABS.map((item) => item.label));
    expect(tabs[0].classes()).toContain('active');
    // 内容区只挂当前页根组件（一个 .panel）
    await waitPanel(wrapper);
    expect(wrapper.find('.content').element.children).toHaveLength(1);
    wrapper.unmount();
  });

  it('点击页签切换挂载对应的页根组件，高亮跟随', async () => {
    const wrapper = mountApp();
    await waitPanel(wrapper);
    const tabs = wrapper.findAll('nav.tabs .tab');
    for (const [index] of TABS.entries()) {
      await tabs[index].trigger('click');
      await waitPanel(wrapper);
      expect(wrapper.find('.content').element.children).toHaveLength(1);
      expect(tabs[index].classes()).toContain('active');
      expect(tabs.filter((tab) => tab.classes().includes('active'))).toHaveLength(1);
    }
    wrapper.unmount();
  });

  it('顶栏右侧容器存在，供各页根组件放页面级主按钮', () => {
    const wrapper = mountApp();
    expect(wrapper.find('.toolbar .toolbar-right').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe('页根组件往顶栏右侧放按钮（Teleport）', () => {
  it('App.vue 的指引写明必须带 defer', () => {
    const source = readSource('src/App.vue');
    expect(source).toContain('defer');
    expect(source).toContain('.toolbar-right');
  });

  it('两个有页面级主按钮的页根组件都写明用 defer', () => {
    for (const file of ['src/components/servers/ServersPanel.vue', 'src/components/project/ProjectsPanel.vue']) {
      const source = readSource(file);
      expect(source).toContain('defer');
      expect(source).toContain('.toolbar-right');
    }
  });
});
