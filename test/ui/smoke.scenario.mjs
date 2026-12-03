/**
 * @file 冒烟场景：打开默认页，确认顶栏与五个页签都在，并截图
 *
 * 由 scripts/ui-check.sh smoke 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * 断言的是应用壳（src/App.vue）：header.toolbar 顶栏，以及 nav.tabs 下按 TABS 顺序排列的五个页签。
 */
/** @type {import('../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  // 默认页不带任何 URL 参数。open 只等到 load 事件，所以先用 waitFor 等应用挂载完成
  { kind: 'open', query: {} },
  { kind: 'waitFor', selector: 'header.toolbar', state: 'visible' },
  { kind: 'assert', selector: 'header.toolbar' },
  { kind: 'assert', selector: 'header.toolbar .title', text: 'Java 热更新' },
  { kind: 'assert', selector: 'nav.tabs .tab:nth-child(1)', text: '热更新' },
  { kind: 'assert', selector: 'nav.tabs .tab:nth-child(2)', text: '台账' },
  { kind: 'assert', selector: 'nav.tabs .tab:nth-child(3)', text: '服务器' },
  { kind: 'assert', selector: 'nav.tabs .tab:nth-child(4)', text: '项目' },
  { kind: 'assert', selector: 'nav.tabs .tab:nth-child(5)', text: 'Arthas' },
  { kind: 'shot', file: '01-默认页.png' },
];
