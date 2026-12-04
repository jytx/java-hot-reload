/**
 * @file 界面走查场景：热更新到生产环境（确认框 → 看差异 → 确认执行 → 完成）
 *
 * 由 scripts/ui-check.sh hot/hot-prod 执行。
 * prod=1：生产服务器绑进 demo-order 模块并预装 Arthas 3.7.3，一个 URL 参数就能走完
 * 「生产节点 → 确认框 → 确认 → 完成」这条链路（实施约定 §6）。
 */
/** 示例 .java 文件：与 src/dev/mock-data.ts 的 MOCK_JAVA_FILE 相同 */
const JAVA_FILE =
  '/Users/dev/code/demo-project/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java';

/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { pick: JAVA_FILE, prod: '1' } },
  { kind: 'waitFor', selector: '.dropzone', state: 'visible' },
  { kind: 'click', selector: '.dropzone .btn' },
  // 选完文件只列出服务器，勾选后才探测；生产那台也要勾上
  { kind: 'waitFor', selector: '.card.nodes .srv', state: 'visible' },
  { kind: 'click', selector: '[data-action="select-all"]' },
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible' },

  // 开了提交前对比的服务器要有醒目标记
  { kind: 'assert', selector: '.card.nodes .srv[data-server-id="srv-103"]', text: '生产' },
  { kind: 'assert', selector: '.card.nodes .node[data-pid="7001"]', text: 'PID 7001' },
  { kind: 'shot', file: '01-含生产节点.png' },

  // 一键热更新：先编译上传，再弹确认框
  { kind: 'click', selector: '[data-action="run"]' },
  { kind: 'waitFor', selector: '.mask .dialog', state: 'visible', timeoutMs: 30000 },
  { kind: 'assert', selector: '.dlg-title', text: '确认热更新' },
  { kind: 'assert', selector: '.dlg-text', text: 'com.example.demo.order.service.SaleOrderService' },
  // 差异正文：两台生产服务器当前版本一致，合并成一份展示
  { kind: 'assert', selector: '.diff-group-name', text: '当前版本一致' },
  { kind: 'assert', selector: '.diff-line.add', text: 'private int extra;' },
  { kind: 'assert', selector: '.diff', text: 'total = -2;' },
  { kind: 'assert', selector: '.diff', text: 'total = -1;' },
  { kind: 'shot', file: '02-生产确认框.png' },

  // 取消确认 → 主按钮恢复可用 → 再次打开确认框
  { kind: 'click', selector: '.mask .btn-group .btn:first-child' },
  { kind: 'waitFor', selector: '.mask', state: 'hidden' },
  { kind: 'assert', selector: '.toast', text: '已取消生产环境确认，尚未执行热更新' },
  { kind: 'click', selector: '[data-action="run"]' },
  { kind: 'waitFor', selector: '.toast', state: 'hidden' },
  { kind: 'waitFor', selector: '.mask .dialog', state: 'visible', timeoutMs: 30000 },

  // 确认执行 → 逐节点替换 → 全部成功
  { kind: 'click', selector: '.mask [data-action="confirm"]' },
  { kind: 'waitFor', selector: '.resultbar.ok', state: 'visible', timeoutMs: 30000 },
  { kind: 'assert', selector: '.resultbar', text: '节点成功' },
  { kind: 'assert', selector: '.log-lines', text: 'retransform success' },
  { kind: 'shot', file: '03-执行完成.png' },
];
