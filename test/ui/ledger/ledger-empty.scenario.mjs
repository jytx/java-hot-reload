/**
 * @file 台账页空态走查场景：一条记录都没有时的引导
 *
 * 由 scripts/ui-check.sh ledger/ledger-empty 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * 用假宿主的 empty=1 预置：没有服务器、没有项目、台账为空（实施约定 §6）。
 */
/** @type {import('../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { tab: 'ledger', empty: '1' } },
  { kind: 'waitFor', selector: '.panel .empty', state: 'visible' },
  { kind: 'assert', selector: '.panel .between', text: '共 0 条，其中未发布 0 条' },
  { kind: 'assert', selector: '.panel .empty', text: '还没有热更新记录' },
  { kind: 'shot', file: '01-空台账.png' },
];
