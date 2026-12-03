/**
 * @file 项目页走查场景：列表 → 新增 → 扫描模块 → 测试匹配 → 保存 → 删除二次确认
 *
 * 走查命令：./scripts/ui-check.sh project/projects
 *
 * 依赖假宿主的预置数据（服务器 101/102/103/104、项目 DemoProject）与两个 URL 参数：
 *   tab=projects  打开就停在项目页
 *   pickDir=…     「选择目录」对话框返回的工程根目录（假宿主的扫描模块只认预置工程的根目录）
 *
 * 断言的要点：列表卡片有模块绑定表；扫描后三个模块各成一行；mvn 参数按引号切分并回显；
 * 「测试匹配」分别命中 1 个、2 个、一个都没命中（没命中时列出该机的 Java 进程）；
 * 改了进程特征之后旧结论要标成过期；保存后新项目出现在列表里；删除要先二次确认。
 */
/** @type {import('../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  // ---- 列表 ----
  { kind: 'open', query: { tab: 'projects', pickDir: '/Users/dev/code/demo-project' } },
  { kind: 'waitFor', selector: '.project-card', state: 'visible' },
  { kind: 'assert', selector: '.project-card .card-name', text: 'DemoProject' },
  { kind: 'assert', selector: '.project-card .bind-table', text: 'demo-order' },
  { kind: 'assert', selector: '.project-card .bind-table', text: 'java.*demo-order' },
  { kind: 'assert', selector: '.project-card .bind-table', text: '192.168.1.101' },
  { kind: 'shot', file: '01-项目列表.png' },

  // ---- 新增：填名称与 JAVA_HOME，用「选择目录」按钮选工程根目录 ----
  { kind: 'click', selector: '.toolbar-right [data-action="add-project"]' },
  { kind: 'waitFor', selector: '.form-title', state: 'visible' },
  { kind: 'shot', file: '02-新增项目表单.png' },
  { kind: 'type', selector: '[data-field="name"]', text: '演示项目' },
  {
    kind: 'type',
    selector: '[data-field="javaHome"]',
    text: '/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home',
  },
  // 含空格的参数用引号括起来：界面上要回显拆成几个参数
  { kind: 'type', selector: '[data-field="mvnArgs"]', text: '-Dfoo="a b" -o' },
  { kind: 'assert', selector: '[data-role="mvn-args-echo"]', text: '2 个参数' },
  { kind: 'click', selector: '[data-action="choose-root"]' },

  // ---- 扫描模块：三行，特征默认 java.*<模块目录> ----
  { kind: 'click', selector: '[data-action="scan"]' },
  { kind: 'waitFor', selector: '.bind-row', state: 'visible' },
  { kind: 'assert', selector: '[data-role="scan-message"]', text: '新增 3 个模块' },

  // ---- 三行都勾上第一台服务器 ----
  { kind: 'click', selector: '.bind-row[data-module-index="0"] .srv-pick input' },
  { kind: 'click', selector: '.bind-row[data-module-index="1"] .srv-pick input' },
  { kind: 'click', selector: '.bind-row[data-module-index="2"] .srv-pick input' },

  // ---- 测试匹配：demo-base 命中 1 个、demo-order 命中 2 个、demo-interface 一个都没命中 ----
  { kind: 'click', selector: '.bind-row[data-module-index="0"] [data-action="test-match"]' },
  { kind: 'waitFor', selector: '.match-row[data-module-index="0"]', state: 'visible' },
  { kind: 'assert', selector: '.match-row[data-module-index="0"]', text: 'demo-base' },
  { kind: 'assert', selector: '.match-row[data-module-index="0"]', text: '匹配到 1 个进程' },
  { kind: 'click', selector: '.bind-row[data-module-index="1"] [data-action="test-match"]' },
  { kind: 'waitFor', selector: '.match-row[data-module-index="1"]', state: 'visible' },
  { kind: 'assert', selector: '.match-row[data-module-index="1"]', text: 'demo-order' },
  { kind: 'assert', selector: '.match-row[data-module-index="1"]', text: '匹配到 2 个进程' },
  { kind: 'click', selector: '.bind-row[data-module-index="2"] [data-action="test-match"]' },
  { kind: 'waitFor', selector: '.match-row[data-module-index="2"]', state: 'visible' },
  { kind: 'assert', selector: '.match-row[data-module-index="2"]', text: 'demo-interface' },
  { kind: 'assert', selector: '.match-row[data-module-index="2"]', text: '未匹配到进程' },

  // ---- 改了进程特征之后，上一次的结论要标成过期 ----
  { kind: 'type', selector: '.bind-row[data-module-index="0"] [data-field="processPattern"]', text: 'java.*根本不存在的东西' },
  { kind: 'waitFor', selector: '[data-role="match-stale"]', state: 'visible' },
  { kind: 'assert', selector: '[data-role="match-stale"]', text: '已经过期' },
  { kind: 'shot', file: '03-扫描模块与测试匹配.png' },

  // ---- 特征改回来，结论重新变有效 ----
  { kind: 'type', selector: '.bind-row[data-module-index="0"] [data-field="processPattern"]', text: 'java.*demo-base' },
  { kind: 'waitFor', selector: '[data-role="match-stale"]', state: 'hidden' },

  // ---- 保存：新项目回到列表 ----
  { kind: 'click', selector: '[data-action="save"]' },
  { kind: 'waitFor', selector: '.form-title', state: 'hidden' },
  { kind: 'assert', selector: '.panel', text: '演示项目' },
  { kind: 'assert', selector: '.toast', text: '项目已添加' },
  { kind: 'shot', file: '04-保存后的列表.png' },

  // ---- 删除：先弹二次确认，打开确认框时清掉上一条 toast，取消后项目还在 ----
  { kind: 'click', selector: '.cards .project-card:nth-child(2) [data-action="delete-project"]' },
  { kind: 'waitFor', selector: '.dialog', state: 'visible' },
  { kind: 'waitFor', selector: '.toast', state: 'hidden' },
  { kind: 'assert', selector: '.dlg-text', text: '演示项目' },
  { kind: 'shot', file: '05-删除二次确认.png' },
  { kind: 'click', selector: '.dialog .btn:not(.danger)' },
  { kind: 'waitFor', selector: '.dialog', state: 'hidden' },
  { kind: 'assert', selector: '.panel', text: '演示项目' },
];
