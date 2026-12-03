/**
 * @file 项目页空态走查场景：一个项目都没有时的引导
 *
 * 走查命令：./scripts/ui-check.sh project/projects-empty
 * 依赖假宿主的 URL 参数：empty=1（预置数据为空：没有服务器、没有项目）
 */
export default [
  { kind: 'open', query: { tab: 'projects', empty: '1' } },
  { kind: 'waitFor', selector: '.card.center', state: 'visible' },
  { kind: 'assert', selector: '.card.center', text: '还没有项目' },
  { kind: 'shot', file: '01-空态.png' },
];
