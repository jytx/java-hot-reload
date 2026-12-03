/**
 * @file 渲染进程入口：开发环境先安装假宿主，再挂载 Vue 应用
 *
 * 浏览器直接打开开发服务器时没有 preload（实施约定 §6）：import.meta.env.DEV 且 window.services 不存在时，
 * 动态加载 src/dev/mock-host.ts 安装假的 services 与 utools；等它装好再挂载，页面首次读配置时宿主已就绪。
 * 生产构建里 import.meta.env.DEV 被替换成 false，整个分支连同动态 import 被消除，假宿主的代码不会进入产物
 * （scripts/build.sh 的产物自检会检查这一点）。
 */
import { createApp } from 'vue';
import App from './App.vue';
import './styles/main.css';

/** 启动应用：先保证宿主可用，再挂载根组件 */
const bootstrap = async (): Promise<void> => {
  if (import.meta.env.DEV && typeof window.services === 'undefined') {
    const { installMockHostFromUrl } = await import('./dev/mock-host');
    installMockHostFromUrl();
  }
  const app = createApp(App);
  // 兜住组件里的未处理错误：某一页出错时，报到控制台（走查工具能看见），
  // 但不让它中断 Vue 的更新队列——否则那一页坏了，整个窗口的点击都不再响应。
  // 页根组件是动态导入的（App.vue）：别的组保存了一个有语法错误的 .vue 时，
  // 动态 import 会抛「Failed to fetch dynamically imported module」，正落在这里。
  app.config.errorHandler = (error, _instance, info) => {
    console.error(`[java-hot-reload] ${info}`, error);
  };
  app.mount('#app');
};

void bootstrap();
