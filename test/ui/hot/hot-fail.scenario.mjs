/**
 * @file 界面走查场景：热更新中途失败（失败即停 → 未执行的节点 → 重试入口）
 *
 * 由 scripts/ui-check.sh hot/hot-fail 执行。
 * scenario=fail：假宿主在 PID 8902 的节点返回 retransform error（实施约定 §6）。
 * 勾选集合在这里显式固定：先「全不选」，再逐个勾上 4 个节点（其中包含 8902），
 * 这样失败停在哪个节点是确定的，不受节点顺序影响。
 */
/** 示例 .java 文件：与 src/dev/mock-data.ts 的 MOCK_JAVA_FILE 相同 */
const JAVA_FILE =
  '/Users/dev/code/demo-project/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java';

/** 本次勾选的节点（含会失败的那个） */
const SELECTED_PIDS = ['31012', '31055', '8871', '8902', '8933'];

/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  { kind: 'open', query: { pick: JAVA_FILE, scenario: 'fail' } },
  { kind: 'waitFor', selector: '.dropzone', state: 'visible' },
  { kind: 'click', selector: '.dropzone .btn' },
  // 选完文件只列出服务器，勾选后才探测；这里要两台都探（节点分布在两台机器上）
  { kind: 'waitFor', selector: '.card.nodes .srv', state: 'visible' },
  { kind: 'click', selector: '[data-action="select-all"]' },
  { kind: 'waitFor', selector: '.card.nodes .node', state: 'visible' },

  // 显式固定勾选集合：全不选 → 逐个勾上
  { kind: 'click', selector: '[data-action="select-none"]' },
  ...SELECTED_PIDS.map((pid) => ({
    kind: 'click',
    selector: `.node[data-pid="${pid}"] input`,
  })),
  { kind: 'assert', selector: '[data-role="selection"]', text: '2 台服务器，5 个节点' },

  // 一键热更新：第 4 个节点失败，后面的节点不再执行
  { kind: 'click', selector: '[data-action="run"]' },
  { kind: 'waitFor', selector: '.resultbar.fail', state: 'visible', timeoutMs: 30000 },
  { kind: 'assert', selector: '.resultbar', text: '节点成功后已停止' },
  { kind: 'assert', selector: '.resultbar', text: 'PID 8902' },
  { kind: 'assert', selector: '.resultbar', text: 'retransform error! java.lang.UnsupportedOperationException: class redefinition failed: attempted to add a method' },
  { kind: 'assert', selector: '.resultbar', text: '完整输出见下方日志' },
  { kind: 'assert', selector: '.node[data-pid="8902"]', text: '失败' },
  { kind: 'assert', selector: '.node[data-pid="8933"]', text: '未执行' },
  { kind: 'assert', selector: '.srv[data-server-id="srv-102"]', text: '1 个成功，1 个失败，1 个未执行' },
  { kind: 'assert', selector: '.log-lines', text: 'retransform error' },
  { kind: 'shot', file: '01-失败即停.png' },

  // 失败后给出「重试未完成节点」入口
  { kind: 'assert', selector: '[data-action="retry"]', text: '重试未完成节点' },
  { kind: 'shot', file: '02-重试入口.png' },
];
