/**
 * @file 应用壳与假宿主的反例：scenario 与 tab 都写错时，页面照常打开，但必须留下控制台错误
 *
 * 由 scripts/ui-check.sh shell/dev-shell-bad-params 执行。这个场景预期「不通过」（退出码 1）：
 * 走查脚本把参数名写错时，假宿主按默认值照常安装，同时用 console.error 报出两个未知参数，
 * 走查工具据此判失败，避免带着错的参数跑出「假通过」。断言本身都成立，所以失败只可能来自控制台错误。
 */
/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { scenario: 'nope', tab: 'settings' } },
  { kind: 'waitFor', selector: '.content .panel', state: 'visible' },
  { kind: 'assert', selector: 'nav.tabs .tab.active', text: '热更新' },
  { kind: 'assert', selector: '.content .panel' },
];
