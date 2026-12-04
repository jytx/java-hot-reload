/**
 * @file 界面走查场景：热更新页的主线（选文件 → 探测 → 一键热更新 → 全部成功）
 *
 * 由 scripts/ui-check.sh hot 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * 用假宿主的预置数据：demo-order 模块部署在 192.168.1.101 与 192.168.1.102，
 * 选中的文件是 SaleOrderService.java（与台账、差异样本同一个类）。
 */
/** 示例 .java 文件：与 src/dev/mock-data.ts 的 MOCK_JAVA_FILE 相同 */
const JAVA_FILE =
  '/Users/dev/code/demo-project/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java';

/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  // pick 参数：让「点击选择文件」与拖拽都返回这个路径（假宿主按 URL 参数返回预置路径）
  { kind: 'open', query: { pick: JAVA_FILE } },
  { kind: 'waitFor', selector: '.dropzone', state: 'visible' },
  { kind: 'assert', selector: '.dropzone', text: '把 .java 文件拖到这里' },
  { kind: 'assert', selector: '.card.center', text: '尚未选择文件' },
  { kind: 'shot', file: '01-未选文件.png' },

  // 选文件：点「点击选择文件」
  { kind: 'click', selector: '.dropzone .btn' },
  // 选完文件只列出绑定的服务器，不连接；勾选哪台才探测哪台
  { kind: 'waitFor', selector: '.card.nodes .srv', state: 'visible' },
  { kind: 'assert', selector: '.card.nodes .srv', text: '未探测' },
  { kind: 'click', selector: '.card.nodes .srv input' },
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible' },
  { kind: 'assert', selector: '.filename', text: 'SaleOrderService.java' },
  // 类全名在文件行里（产物那一行要编译完才有）
  { kind: 'assert', selector: '.file-row .file-class', text: 'com.example.demo.order.service.SaleOrderService' },
  { kind: 'assert', selector: '.kv', text: 'demo-order' },
  { kind: 'assert', selector: '.card.nodes .srv', text: '192.168.1.101' },
  { kind: 'assert', selector: '.card.nodes .node', text: 'PID 31012' },
  { kind: 'assert', selector: '.card.nodes .srv', text: 'Arthas 3.7.3' },
  { kind: 'shot', file: '02-探测完成.png' },

  // 一键热更新：编译 → 上传 → 逐节点替换
  { kind: 'click', selector: '[data-action="run"]' },
  { kind: 'waitFor', selector: '.resultbar.ok', state: 'visible', timeoutMs: 30000 },
  { kind: 'assert', selector: '.resultbar', text: '节点成功' },
  { kind: 'assert', selector: '.log-lines', text: 'retransform success' },
  { kind: 'assert', selector: '.card.nodes .node-state', text: '成功' },
  { kind: 'shot', file: '03-执行完成.png' },

  // 拖动分隔条：日志区变高，步骤区相应变矮（窗口高度有限，两边自己分配）
  { kind: 'drag', selector: '[data-role="log-resizer"]', dy: -70 },
  { kind: 'waitMs', ms: 200 },
  { kind: 'shot', file: '04-拖高日志区.png' },
  // 往下拖回去：日志区矮一些，步骤区能多看一点
  { kind: 'drag', selector: '[data-role="log-resizer"]', dy: 70 },
  { kind: 'waitMs', ms: 200 },
  { kind: 'shot', file: '05-拖回日志区.png' },
];
