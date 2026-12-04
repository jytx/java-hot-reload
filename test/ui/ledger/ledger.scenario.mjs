/**
 * @file 台账页走查场景：默认只看未发布、连点不误标（双击的第二下被忽略）、切换筛选、复制、标记已发布、删除二次确认
 *
 * 由 scripts/ui-check.sh ledger 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * 走的是开发环境的假宿主：预置 3 条台账记录（2 条未发布、1 条已发布），见 src/dev/mock-processes.ts。
 * 断言用的类名与统计都来自那三条预置记录：
 *   第 1 条 SaleOrderService（5 个节点：3 成功 1 失败 1 未执行，成功率 3/5）
 *   第 2 条 MenuService（2 个节点全成功，未发布）
 *   第 3 条 OrderMapper（4 个节点全成功，已发布）
 */
/** @type {import('../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  // 默认停在台账页：URL 带 tab=ledger，假宿主会在应用挂载前切好页签
  { kind: 'open', query: { tab: 'ledger' } },
  { kind: 'waitFor', selector: '.card.ledger', state: 'visible' },
  // 默认「仅看未发布」是勾上的：只有 2 条未发布的记录出现
  { kind: 'assert', selector: '.panel .between', text: '共 3 条，其中未发布 2 条' },
  { kind: 'assert', selector: '[data-action="copy-selected"]', text: '复制选中' },
  { kind: 'assert', selector: '.rec', text: 'com.example.demo.order.service.SaleOrderService' },
  { kind: 'assert', selector: '.rec', text: '成功 3/5（60%）' },
  { kind: 'assert', selector: '.rec', text: '未发布' },
  { kind: 'assert', selector: '.rec', text: '101：' },
  { kind: 'assert', selector: '.rec', text: '8902 失败' },
  { kind: 'assert', selector: '.rec', text: '8933 未执行' },
  { kind: 'shot', file: '01-默认只看未发布.png' },

  // 第 1 条记了差异（预置数据里给它加了 SaleOrderService 的改动）：
  // 差异默认收起，点「查看差异」才展开；第 2 条没记差异，写明了原因
  { kind: 'assert', selector: '.rec:nth-child(1)', text: '查看差异' },
  { kind: 'assert', selector: '.rec:nth-child(2)', text: '未记录差异' },
  { kind: 'click', selector: '.rec:nth-child(1) [data-action="toggle-diff"]' },
  { kind: 'waitFor', selector: '.rec:nth-child(1) .ledger-diff', state: 'visible' },
  { kind: 'assert', selector: '.rec:nth-child(1) .ledger-diff', text: 'com.example.demo.order.service.SaleOrderService' },
  { kind: 'assert', selector: '.rec:nth-child(1) .ledger-diff', text: 'return basePrice * discount;' },
  { kind: 'shot', file: '01b-展开差异.png' },
  { kind: 'click', selector: '.rec:nth-child(1) [data-action="toggle-diff"]' },
  { kind: 'waitFor', selector: '.rec:nth-child(1) .ledger-diff', state: 'hidden' },

  // 连点两次「标记已发布」：第一次标记后这一行不消失，第二下仍落在同一条记录上。
  // 这一下是双击的后半下，被点击守卫忽略：既不会把上移后的下一条也标成已发布，
  // 也不会把刚标好的这一条改回未发布
  { kind: 'click', selector: '.rec:nth-child(1) [data-action="toggle-released"]' },
  { kind: 'assert', selector: '.rec:nth-child(1) .badge', text: '已发布' },
  { kind: 'assert', selector: '.rec:nth-child(2) .badge', text: '未发布' },
  { kind: 'click', selector: '.rec:nth-child(1) [data-action="toggle-released"]' },
  { kind: 'assert', selector: '.rec:nth-child(1) .badge', text: '已发布' },
  { kind: 'assert', selector: '.panel .between', text: '共 3 条，其中未发布 1 条' },
  { kind: 'shot', file: '02-连点不误标.png' },

  // 取消「仅看未发布」：已发布的记录也出现
  { kind: 'click', selector: 'input[data-role="only-unreleased"]' },
  { kind: 'waitFor', selector: '.rec:nth-child(3)', state: 'visible' },
  { kind: 'assert', selector: '.rec:nth-child(3)', text: 'com.example.demo.order.dao.OrderMapper' },
  { kind: 'assert', selector: '.rec:nth-child(3)', text: '已发布' },
  { kind: 'shot', file: '03-含已发布记录.png' },

  // 复制一条记录：出现轻提示
  { kind: 'click', selector: '.rec:nth-child(1) [data-action="copy"]' },
  { kind: 'waitFor', selector: '.toast', state: 'visible' },
  { kind: 'assert', selector: '.toast', text: '已复制这条记录' },
  { kind: 'shot', file: '04-复制记录提示.png' },
  { kind: 'waitFor', selector: '.toast', state: 'hidden', timeoutMs: 6000 },

  // 勾选两条未发布记录后点「复制选中」
  { kind: 'click', selector: '.rec:nth-child(1) [data-role="select-record"]' },
  { kind: 'click', selector: '.rec:nth-child(2) [data-role="select-record"]' },
  { kind: 'click', selector: '[data-action="copy-selected"]' },
  { kind: 'waitFor', selector: '.toast', state: 'visible' },
  { kind: 'assert', selector: '.toast', text: '已复制选中记录（2 条）' },
  { kind: 'waitFor', selector: '.toast', state: 'hidden', timeoutMs: 6000 },

  // 标记已发布：徽标与统计跟着变（第 1 条上面已经标过，这次标第 2 条）
  { kind: 'click', selector: '.rec:nth-child(2) [data-action="toggle-released"]' },
  { kind: 'assert', selector: '.rec:nth-child(2) .badge', text: '已发布' },
  { kind: 'assert', selector: '.panel .between', text: '共 3 条，其中未发布 0 条' },
  { kind: 'assert', selector: '.toast', text: '已标记为已发布' },
  { kind: 'shot', file: '05-标记已发布.png' },

  // 删除记录：先弹二次确认，打开确认框时清掉上一条 toast
  { kind: 'click', selector: '.rec:nth-child(3) [data-action="remove"]' },
  { kind: 'waitFor', selector: '.dialog', state: 'visible' },
  { kind: 'waitFor', selector: '.toast', state: 'hidden' },
  { kind: 'assert', selector: '.dialog', text: 'com.example.demo.order.dao.OrderMapper' },
  { kind: 'assert', selector: '.dialog', text: 'DemoProject / demo-order' },
  { kind: 'shot', file: '06-删除二次确认.png' },
  { kind: 'click', selector: '.dialog .btn.danger' },
  { kind: 'waitFor', selector: '.dialog', state: 'hidden' },
  { kind: 'assert', selector: '.panel .between', text: '共 2 条' },
  { kind: 'shot', file: '07-删除后.png' },
];
