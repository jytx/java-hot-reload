<script setup lang="ts">
/**
 * @file 应用根组件：界面壳 —— 顶栏（标题 + 五个页签）与内容区
 *
 * 这里只做两件事：按 useNav 的当前页签挂载对应的页根组件；进入时把窗口高度调到 660。
 * 不放任何业务：各页的状态与动作由各页根组件自己管理，跨页共享的配置走 useConfig。
 * 约束（实施约定 §2）：只挂载当前页签（:key=tab，切换即卸载重建）；页根组件路径固定。
 * 页根组件用 defineAsyncComponent 动态导入：某组保存了有语法错误的 .vue 时不会让整页白屏。
 * 页签需要顶栏右侧的页面级主按钮（如「＋ 新增服务器」）时，在页根组件里用
 * <Teleport defer to=".toolbar-right"> 放进顶栏右侧容器，随页签一起卸载。
 * defer 不能省：.toolbar-right 容器与页根组件在同一次挂载里创建，不加 defer 时
 * Teleport 在挂载那一刻还找不到目标（Vue 报 Invalid Teleport target on mount），
 * 按钮不会渲染；走查用 open?tab=servers 直接打开该页签时必现。
 */
import { onMounted, defineAsyncComponent, h, type Component } from 'vue';
import { TABS, useNav, type TabId } from './composables/useNav';
import { setExpendHeight } from './services/hot-client';

/** 插件窗口高度：布局图按 800 × 660 绘制（方案 §5） */
const WINDOW_HEIGHT = 660;

/** 页签加载失败时的提示（页面加载失败、chunk 取不到等） */
const PANEL_LOAD_ERROR = '页面加载失败：这一页的代码没能加载出来（详见开发服务器日志与浏览器控制台）。';

/** 加载失败时渲染的占位：给出提示而不是白屏 */
const PanelError = {
  setup: () => () =>
    h('div', { class: 'panel' }, [h('p', { class: 'empty' }, PANEL_LOAD_ERROR)]),
};

/** 加载中的占位：chunk 还没到时给个说法，别白屏 */
const PanelLoading = {
  setup: () => () =>
    h('div', { class: 'panel' }, [h('p', { class: 'empty' }, '加载中…')]),
};

/**
 * 造一个页根组件的异步加载器
 * @param {() => Promise<unknown>} loader - 动态 import
 * @returns {Component} 异步组件
 */
const asyncPanel = (loader: () => Promise<unknown>): Component =>
  defineAsyncComponent({
    loader: loader as () => Promise<Component>,
    // 加载失败时渲染提示，不重试：重试也拿不到，只会刷控制台
    errorComponent: PanelError,
    // 加载超过 200ms 才显示提示：chunk 很快就到，一闪而过反而晃眼
    loadingComponent: PanelLoading,
    delay: 200,
    timeout: 15000,
    onError: (error, _retry, fail) => {
      console.error('[java-hot-reload] 页签组件加载失败', error);
      fail();
    },
  });

/**
 * 页签 id → 页根组件
 *
 * 五个页根组件都用 defineAsyncComponent 动态导入：某个组保存了一个有语法错误的 .vue 时，
 * 静态导入会让整个模块图加载失败，整页白屏，其余组的走查也一起挂掉；动态导入只影响那一个页签，
 * 顶栏与其它页签照常可用（那一页在控制台报错，走查工具可按来源路径忽略，见 scripts/lib/ui-check.mjs）。
 */
const PANELS: Record<TabId, Component> = {
  hot: asyncPanel(() => import('./components/hot/HotPanel.vue')),
  ledger: asyncPanel(() => import('./components/ledger/LedgerPanel.vue')),
  servers: asyncPanel(() => import('./components/servers/ServersPanel.vue')),
  projects: asyncPanel(() => import('./components/project/ProjectsPanel.vue')),
  arthas: asyncPanel(() => import('./components/arthas/ArthasPanel.vue')),
};

const { tab, goTo } = useNav();

/**
 * 空闲时把五个页签的 chunk 都预取下来
 *
 * 页签是动态导入的：第一次点开某个页签要等 chunk 加载完才显示（开发服务器下还要现编译一遍，
 * 更慢）。预取之后用户点开就是秒开，不用等。
 */
const prefetchPanels = (): void => {
  const load = (): void => {
    void import('./components/hot/HotPanel.vue');
    void import('./components/ledger/LedgerPanel.vue');
    void import('./components/servers/ServersPanel.vue');
    void import('./components/project/ProjectsPanel.vue');
    void import('./components/arthas/ArthasPanel.vue');
  };
  // 空闲时再预取：别跟首屏渲染抢主线程
  if (typeof requestIdleCallback === 'function') requestIdleCallback(load);
  else setTimeout(load, 300);
};

// 进入时调整窗口高度；经 hot-client 调用，宿主不可用（浏览器里直接打开页面）时无事发生
onMounted(() => {
  setExpendHeight(WINDOW_HEIGHT);
  prefetchPanels();
});
</script>

<template>
  <div class="app">
    <header class="toolbar">
      <h1 class="title">Java 热更新</h1>
      <nav class="tabs" role="tablist" aria-label="功能页签">
        <button
          v-for="item in TABS"
          :key="item.id"
          type="button"
          role="tab"
          class="tab"
          :class="{ active: tab === item.id }"
          :aria-selected="tab === item.id"
          @click="goTo(item.id, {})"
        >
          {{ item.label }}
        </button>
      </nav>
      <!-- 页签的页面级主按钮的落点，由各页根组件通过 Teleport 放入 -->
      <div class="toolbar-right" />
    </header>

    <main class="content">
      <component :is="PANELS[tab]" :key="tab" />
    </main>
  </div>
</template>
