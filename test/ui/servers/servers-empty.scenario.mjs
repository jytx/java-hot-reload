/**
 * @file 服务器页空态走查场景：还没有服务器时的引导
 *
 * 由 scripts/ui-check.sh servers/servers-empty 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * empty=1 是假宿主的 URL 参数（实施约定 §6）：预置数据为空，用来走查首次使用的界面。
 */
/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { tab: 'servers', empty: '1' } },
  { kind: 'waitFor', selector: '.panel [data-role="empty"]', state: 'visible' },
  { kind: 'assert', selector: '.panel [data-role="empty"]', text: '还没有服务器' },
  { kind: 'assert', selector: '.toolbar-right [data-action="create"]', text: '新增服务器' },
  { kind: 'shot', file: '01-空态.png' },
];
