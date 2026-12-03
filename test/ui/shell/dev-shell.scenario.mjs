/**
 * @file 应用壳与假宿主场景：tab 参数定位页签、点击切换页签、各 scenario 参数都能正常打开
 *
 * 由 scripts/ui-check.sh shell/dev-shell 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * 断言的是应用壳（src/App.vue）与开发环境假宿主（src/dev/）的 URL 参数：
 *   tab        打开即停在指定页签（实施约定未列，来源是走查工具 open 步骤的契约）
 *   scenario   fail / diff-error / slow，页面是空壳时没有可见差别，这里只确认参数被接受、没有控制台错误
 *   prod       传 1 时进入「生产部署」预置：生产服务器绑进模块并预装 Arthas，
 *               「生产节点 + 确认框」那条链路（走查场景 hot-prod）用得上
 * 同一场景里多次 open：每次都是整页重新加载，open 只等到 load 事件，之后一律用 waitFor 等应用挂载完成。
 *
 * 职责边界：这个场景只管应用壳与假宿主。各页签自己的页面能否打开由各页组负责：
 * - 这里不断言内容区里出现了页根组件的内容（那是各页组的实现）；
 * - 并行期间别组的 .vue 可能有语法错误，那会让动态导入抛异常。ignoreErrorPaths 声明忽略这些组件，
 *   它们坏了不该让这个不属于任何单元的场景失败。
 * 「内容区挂载了页根组件」这条由单测 test/components/app-shell.test.ts 保证（直接 mount，不受别组影响）。
 *
 * 断言只依赖骨架的结构（页签高亮），不依赖各页根组件的占位文字：各页组替换自己的空壳后，这里依然成立。
 */

/** 忽略各页签组件的加载失败：这些文件归各页组，出错不该让本场景失败 */
export const ignoreErrorPaths = [
  'components/hot/HotPanel.vue',
  'components/ledger/LedgerPanel.vue',
  'components/servers/ServersPanel.vue',
  'components/project/ProjectsPanel.vue',
  'components/arthas/ArthasPanel.vue',
];

/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  // ---- tab 参数：打开即停在台账页 ----
  { kind: 'open', query: { tab: 'ledger' } },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '台账' },
  { kind: 'shot', file: '01-tab参数打开即停在台账页.png' },

  // ---- 点击页签切换：高亮跟随（内容区挂载的是哪个页根组件，由各页组自己保证）----
  { kind: 'click', selector: 'nav.tabs .tab:nth-child(3)' },
  { kind: 'waitMs', ms: 60 },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '服务器' },
  { kind: 'click', selector: 'nav.tabs .tab:nth-child(4)' },
  { kind: 'waitMs', ms: 60 },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '项目' },
  { kind: 'click', selector: 'nav.tabs .tab:nth-child(5)' },
  { kind: 'waitMs', ms: 60 },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: 'Arthas' },
  { kind: 'shot', file: '02-点击切到Arthas页.png' },
  { kind: 'click', selector: 'nav.tabs .tab:nth-child(1)' },
  { kind: 'waitMs', ms: 60 },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '热更新' },

  // ---- 不带参数：默认停在热更新页 ----
  { kind: 'open', query: {} },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '热更新' },

  // ---- 各场景参数：页面照常打开，没有控制台错误 ----
  { kind: 'open', query: { scenario: 'fail' } },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '热更新' },
  { kind: 'open', query: { scenario: 'diff-error' } },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '热更新' },
  { kind: 'open', query: { scenario: 'slow' } },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '热更新' },

  // ---- 生产部署预置：生产服务器绑进模块并预装 Arthas ----
  { kind: 'open', query: { prod: '1' } },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '热更新' },

  // ---- 多个参数同时给：tab 与其它参数互不影响 ----
  {
    kind: 'open',
    query: {
      tab: 'arthas',
      scenario: 'fail',
      pick: '/demo/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java',
      clipboard: '/demo/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java',
    },
  },
  { kind: 'waitFor', selector: 'nav.tabs .tab.active', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: 'Arthas' },
  { kind: 'shot', file: '03-多参数同时给.png' },
];
