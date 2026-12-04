/**
 * @file 界面走查场景：一次热更多个文件（同模块的两个文件一起选、不同模块的被拒、粘贴追加、全部成功）
 *
 * 由 scripts/ui-check.sh hot/hot-multi 执行。
 * pick 参数给三个路径，模拟文件对话框一次多选：两个在 demo-order 模块，一个在 demo-base 模块——
 * 目标节点是按模块探测的，不同模块的文件不能一起热更，界面要把它拒掉并说明原因，前两个照常进列表。
 */
/** demo-order 模块的 service 包 */
const ORDER_DIR = '/Users/dev/code/demo-project/demo-order/src/main/java/com/example/demo/order/service';
const SALE_ORDER = `${ORDER_DIR}/SaleOrderService.java`;
const ORDER_MENU = `${ORDER_DIR}/MenuService.java`;
/** demo-base 模块下的文件：文件名与 ORDER_MENU 相同，但属于另一个模块 */
const BASE_MENU = '/Users/dev/code/demo-project/demo-base/src/main/java/com/example/base/menu/service/MenuService.java';

/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { pick: [SALE_ORDER, ORDER_MENU, BASE_MENU] } },
  { kind: 'waitFor', selector: '.dropzone', state: 'visible' },
  // 文案要说清楚可以一次给多个；粘贴框两种形态都在
  { kind: 'assert', selector: '.drop-main', text: '把 .java 文件拖到这里（可一次拖多个）' },
  { kind: 'assert', selector: '.dropzone textarea' },

  // 文件对话框多选：同模块的两个进了列表，另一个模块的被拒
  { kind: 'click', selector: '.dropzone .btn' },
  // 选完文件只列出服务器，勾选后才探测
  { kind: 'waitFor', selector: '.card.nodes .srv', state: 'visible' },
  { kind: 'click', selector: '.card.nodes .srv input' },
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible' },
  { kind: 'assert', selector: '.file-row:nth-child(1)', text: 'SaleOrderService.java' },
  { kind: 'assert', selector: '.file-row:nth-child(1)', text: 'com.example.demo.order.service.SaleOrderService' },
  { kind: 'assert', selector: '.file-row:nth-child(2)', text: 'MenuService.java' },
  { kind: 'assert', selector: '.file-row:nth-child(2)', text: 'com.example.demo.order.service.MenuService' },
  { kind: 'assert', selector: '.filecard', text: '已选 2 个文件' },
  { kind: 'assert', selector: '.filecard', text: 'demo-order' },
  { kind: 'assert', selector: '.toast', text: '1 个文件没有加入（MenuService.java：一次只能热更同一个模块的文件' },
  { kind: 'shot', file: '01-两个文件.png' },

  // 粘贴已经在列表里的路径：跳过并提示，同一个文件不热更两遍
  { kind: 'waitFor', selector: '.toast', state: 'hidden' },
  { kind: 'type', selector: '.filecard textarea', text: SALE_ORDER },
  { kind: 'key', key: 'Enter' },
  { kind: 'assert', selector: '.toast', text: '1 个文件已经在列表里，已跳过' },
  { kind: 'assert', selector: '.filecard', text: '已选 2 个文件' },

  // 移除一个文件，再用粘贴追加回来（粘贴是追加，不是替换）
  { kind: 'click', selector: '.file-row:nth-child(2) [data-action="remove-file"]' },
  { kind: 'waitFor', selector: '.file-row:nth-child(2)', state: 'hidden' },
  { kind: 'assert', selector: '.filecard', text: '已选 1 个文件' },
  // 移除后会重新探测：等节点回来、粘贴框恢复可用再粘贴
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible' },
  { kind: 'waitMs', ms: 300 },
  { kind: 'type', selector: '.filecard textarea', text: ORDER_MENU },
  { kind: 'key', key: 'Enter' },
  { kind: 'waitFor', selector: '.file-row:nth-child(2)', state: 'visible' },
  { kind: 'assert', selector: '.file-row:nth-child(2)', text: 'MenuService.java' },
  { kind: 'shot', file: '02-粘贴追加.png' },

  // 一键热更新：两个类一起编译、上传、替换
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible' },
  { kind: 'click', selector: '[data-action="run"]' },
  { kind: 'waitFor', selector: '.resultbar.ok', state: 'visible', timeoutMs: 30000 },
  { kind: 'assert', selector: '.resultbar', text: '节点成功' },
  // SaleOrderService 有两个内部类、MenuService 有一个：两个类共 5 个 class
  { kind: 'assert', selector: '.log-lines', text: '2 个类共 5 个 class' },
  { kind: 'assert', selector: '.log-lines', text: 'retransform success, size: 5' },
  // 产物按类分行：每个类一行（类全名 → 它的 class 文件）
  { kind: 'assert', selector: '.artifact-row[data-class-name="com.example.demo.order.service.SaleOrderService"]', text: 'SaleOrderService$Query.class' },
  { kind: 'assert', selector: '.artifact-row[data-class-name="com.example.demo.order.service.MenuService"]', text: 'MenuService$Node.class' },
  { kind: 'assert', selector: '.artifact-version', text: '产物 v52' },
  { kind: 'shot', file: '03-两个类热更完成.png' },
];
