/**
 * @file 界面走查场景：点节点行查看节点详情
 *
 * 由 scripts/ui-check.sh hot/hot-node-detail 执行。
 * 节点行里的命令行是截断的（启动参数动辄上千字），点节点行要能看到完整信息，
 * 便于判断程序找到的节点对不对：属主、启动时间、telnet 端口、匹配特征、完整命令行。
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

  // 点节点行：打开详情弹窗
  { kind: 'click', selector: '.node[data-pid="31012"]' },
  { kind: 'waitFor', selector: '.node-detail', state: 'visible' },
  { kind: 'assert', selector: '.node-detail', text: '31012' },
  { kind: 'assert', selector: '.node-detail', text: '192.168.1.101' },
  // 匹配用的进程特征也要能看到：用户靠它判断程序是按什么规则挑出这个节点的
  { kind: 'assert', selector: '.node-detail', text: 'java.*demo-order' },
  // 完整命令行给的是原文，不是节点行里那段截断的
  { kind: 'assert', selector: '.node-detail-cmd', text: 'java' },
  { kind: 'shot', file: '01-节点详情.png' },

  // 关掉弹窗
  { kind: 'click', selector: '[data-action="close-detail"]' },
  { kind: 'waitFor', selector: '.node-detail', state: 'hidden' },
  { kind: 'shot', file: '02-详情已关闭.png' },
];
