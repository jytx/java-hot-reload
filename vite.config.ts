import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// Vite 构建配置：
// - base './'：产物以相对路径引用资源，宿主以本地文件方式加载插件时必需
// - 端口固定 3103：避开 mybatis-log（3101）与 ssh-reverse-proxy（3102），由 plugin.json 的 development.main 指向
// - strictPort：端口被占用时直接失败，而不是悄悄换到别的端口让宿主连到空处
// - host 127.0.0.1：只监听本机回环。开发服务器承载着服务器凭据表单，不对局域网开放
// - clearScreen：保留终端里的历史输出，后台运行时日志更连贯
// - hmr.overlay 关掉：Vite 的语法错误遮罩是覆盖整个视口的固定层，一旦某个 .vue 有语法错误，
//   界面走查的坐标点击全被它吃掉（页签点不动）。关掉后那一页只是空白，
//   错误信息仍在开发服务器日志与浏览器控制台里（走查工具会按来源路径忽略别组的错误）
export default defineConfig({
  base: './',
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 3103,
    strictPort: true,
    clearScreen: false,
    hmr: {
      overlay: false,
    },
  },
  build: {
    // 产物输出到 dist/，连同 public/ 中的 plugin.json、preload.js、host/ 模块、logo.png
    // 以及 build.sh 拷入的 node_modules/ssh2 一起构成完整插件应用目录
    outDir: 'dist',
  },
});
