import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

// vitest 独立配置：
// - 组件测试需要 vue 插件编译 .vue，DOM 环境用 happy-dom
// - 只收 test/ 下的 *.test.ts：test/ui/ 下的 *.scenario.mjs 是界面走查脚本，由 scripts/ui-check.sh 执行，不归 vitest 管
export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.ts'],
  },
});
