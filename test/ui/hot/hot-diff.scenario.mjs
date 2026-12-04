/**
 * @file 界面走查场景：「代码差异」（编译上传 → 取差异 → 只读预览框 → 关闭，不执行热更新）
 *
 * 由 scripts/ui-check.sh hot/hot-diff 执行。
 * 用假宿主的预置数据：demo-order 模块部署在 192.168.1.101 与 192.168.1.102。
 * 这一条路走到取差异就收场，不替换任何 class，也不记台账。
 */
/** 示例 .java 文件：与 src/dev/mock-data.ts 的 MOCK_JAVA_FILE 相同 */
const JAVA_FILE =
  '/Users/dev/code/demo-project/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java';

/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { pick: JAVA_FILE } },
  { kind: 'waitFor', selector: '.dropzone', state: 'visible' },
  { kind: 'click', selector: '.dropzone .btn' },
  // 选完文件只列出服务器，勾选后才探测
  { kind: 'waitFor', selector: '.card.nodes .srv', state: 'visible' },
  { kind: 'click', selector: '.card.nodes .srv input' },
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible' },

  // 「代码差异」按钮在「一键热更新」前面
  { kind: 'assert', selector: '[data-action="preview-diff"]', text: '代码差异' },
  { kind: 'assert', selector: '.step-execute .step-head .btn.primary', text: '一键热更新' },
  { kind: 'shot', file: '01-代码差异按钮.png' },

  // 点「代码差异」：编译 → 上传 → 取差异 → 弹出只读的差异框
  { kind: 'click', selector: '[data-action="preview-diff"]' },
  { kind: 'waitFor', selector: '.mask .dialog', state: 'visible', timeoutMs: 30000 },
  { kind: 'assert', selector: '.dlg-title', text: '代码差异' },
  { kind: 'assert', selector: '.dlg-text', text: '本次不会替换任何 class' },
  { kind: 'assert', selector: '.diff-line.add', text: 'private int extra;' },
  { kind: 'assert', selector: '.diff', text: 'total = -2;' },
  { kind: 'assert', selector: '.diff', text: 'total = -1;' },
  // 只有「关闭」：生产确认框的「确认执行」按钮不在这儿
  { kind: 'assert', selector: '[data-action="close-diff"]', text: '关闭' },
  { kind: 'waitFor', selector: '[data-action="confirm"]', state: 'hidden' },
  { kind: 'shot', file: '02-代码差异预览框.png' },

  // 关闭后没有结果条：这一轮没有执行任何节点替换
  { kind: 'click', selector: '[data-action="close-diff"]' },
  { kind: 'waitFor', selector: '.mask', state: 'hidden' },
  { kind: 'waitFor', selector: '.resultbar', state: 'hidden' },
  { kind: 'assert', selector: '.log-lines', text: '未执行热更新' },
  { kind: 'shot', file: '03-关闭预览框.png' },
];
