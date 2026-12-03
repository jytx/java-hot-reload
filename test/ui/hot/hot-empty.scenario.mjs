/**
 * @file 界面走查场景：还没有服务器与项目时的引导
 *
 * 由 scripts/ui-check.sh hot/hot-empty 执行。
 * empty=1：假宿主预置数据为空（没有服务器、没有项目、台账为空），页面要给出到对应页添加的引导。
 */
/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { empty: '1' } },
  { kind: 'waitFor', selector: '.guide', state: 'visible' },
  { kind: 'assert', selector: '.guide', text: '还没有配置项目' },
  { kind: 'assert', selector: '.guide .btn', text: '去项目页' },
  // 未选文件时 ②③ 两区置灰
  { kind: 'assert', selector: '.dropzone', text: '把 .java 文件拖到这里' },
  { kind: 'shot', file: '01-空配置引导.png' },
];
