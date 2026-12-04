/**
 * @file 界面走查场景：文件行的「刷新」按钮（重新读文件，按内容修正类全名）
 *
 * 由 scripts/ui-check.sh hot/hot-refresh 执行。
 * 假宿主对预置工程里的 .java 会返回一段按路径造出来的源码（package 与类名与路径一致），
 * 所以点「刷新」之后类全名不变，但能确认按钮在工作。
 */
/** 示例 .java 文件：与 src/dev/mock-data.ts 的 MOCK_JAVA_FILE 相同 */
const JAVA_FILE =
  '/Users/dev/code/demo-project/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java';

/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { pick: JAVA_FILE } },
  { kind: 'waitFor', selector: '.dropzone', state: 'visible' },
  { kind: 'click', selector: '.dropzone .btn' },
  // 选完文件只列出服务器，勾选后才探测；探测期间「刷新」是禁用的
  { kind: 'waitFor', selector: '.card.nodes .srv', state: 'visible' },
  { kind: 'click', selector: '.card.nodes .srv input' },
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible', timeoutMs: 10000 },
  { kind: 'waitFor', selector: '.file-row', state: 'visible' },

  // 文件行上有两个按钮：刷新在移除左边
  { kind: 'assert', selector: '.file-row [data-action="refresh-file"]', text: '刷新' },
  { kind: 'assert', selector: '.file-row [data-action="remove-file"]', text: '移除' },
  { kind: 'shot', file: '01-刷新按钮.png' },

  // 点「刷新」：重新读一遍文件，按内容里的包名与类名修正类全名
  { kind: 'click', selector: '.file-row [data-action="refresh-file"]' },
  { kind: 'waitMs', ms: 800 },
  { kind: 'shot', file: '02-刷新之后.png' },
  // 文件行还在、类全名也没变：说明确实读了一遍并比对了
  { kind: 'assert', selector: '.file-row .file-class', text: 'com.example.demo.order.service.SaleOrderService' },
  { kind: 'assert', selector: '.toast', text: '类全名没有变化' },
];
