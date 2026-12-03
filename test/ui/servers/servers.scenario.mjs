/**
 * @file 服务器页走查场景：列表 → 探测 → 编辑 → 测试连接 → 保存
 *
 * 由 scripts/ui-check.sh servers/servers 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * 打开的是开发服务器的假宿主（实施约定 §6）：预置四台服务器（两台测试、两台生产），
 * 生产的那两台没装 Arthas，探测后应当出现「安装」入口。
 */
/** @type {import('../../../scripts/lib/ui-check-steps.mjs').RawStep[]} */
export default [
  // 直接定位到服务器页；open 只等到 load 事件，后面的内容用 waitFor 等
  { kind: 'open', query: { tab: 'servers' } },
  { kind: 'waitFor', selector: '.panel .srv-card', state: 'visible' },

  // 列表：顶栏右侧的「＋ 新增服务器」（Teleport 过去的）、卡片内容
  { kind: 'assert', selector: '.toolbar-right [data-action="create"]', text: '新增服务器' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) .card-name', text: '192.168.1.101' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) .card-head', text: 'root@192.168.1.101:22' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) .card-head .badge', text: '测试环境' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) .card-head .badge:nth-of-type(2)', text: '密码' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) .card-foot', text: 'DemoProject：demo-order' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(3) .card-head .badge', text: '生产环境' },
  { kind: 'shot', file: '01-服务器列表.png' },

  // 探测第一台：Arthas 与 Java 版本显示出来
  // 「重新探测」按钮只在探测成功后出现，用它当「探测已完成」的信号
  { kind: 'click', selector: '.cards .srv-card:nth-child(1) [data-action="probe"]' },
  { kind: 'waitFor', selector: '.cards .srv-card:nth-child(1) [data-action="reprobe"]', state: 'visible' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) [data-role="zone-arthas"]', text: '3.7.3' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) [data-role="zone-java"]', text: '1.8.0_332' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) [data-role="probe-status"]', text: '连接正常' },

  // 第三台是生产服务器且没装 Arthas：探测后出现「安装」
  { kind: 'click', selector: '.cards .srv-card:nth-child(3) [data-action="probe"]' },
  { kind: 'waitFor', selector: '.cards .srv-card:nth-child(3) [data-action="install"]', state: 'visible' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(3) [data-role="zone-arthas"]', text: '未安装' },
  { kind: 'shot', file: '02-探测结果.png' },

  // 编辑第一台：改名字、测连接、保存
  { kind: 'click', selector: '.cards .srv-card:nth-child(1) [data-action="edit"]' },
  { kind: 'waitFor', selector: 'form[data-role="server-form"]', state: 'visible' },
  { kind: 'assert', selector: '.form-title', text: '编辑：192.168.1.101' },
  { kind: 'type', selector: '[data-field="name"]', text: 'DemoProject 测试机' },
  // 「开始时发送文本」：留空时不切换，填了 su 就说明切到哪个用户
  { kind: 'assert', selector: '[data-role="start-text-hint"]', text: '留空' },
  { kind: 'type', selector: '[data-field="startText"]', text: 'su - appuser' },
  { kind: 'assert', selector: '[data-role="start-text-hint"]', text: 'appuser' },
  { kind: 'click', selector: '[data-action="test"]' },
  { kind: 'waitFor', selector: '[data-role="test-result"]', state: 'visible' },
  { kind: 'assert', selector: '[data-role="test-result"]', text: '连接成功' },
  { kind: 'shot', file: '03-编辑表单.png' },

  { kind: 'click', selector: '[data-action="save"]' },
  { kind: 'waitFor', selector: '.cards .srv-card:nth-child(1) .card-name', state: 'visible' },
  { kind: 'assert', selector: '.cards .srv-card:nth-child(1) .card-name', text: 'DemoProject 测试机' },
  { kind: 'shot', file: '04-保存后.png' },

  // 删除：先弹二次确认，确认后卡片消失
  { kind: 'click', selector: '.cards .srv-card:nth-child(4) [data-action="remove"]' },
  { kind: 'waitFor', selector: '.mask .dialog', state: 'visible' },
  { kind: 'assert', selector: '.mask .dialog .dlg-title', text: '删除服务器' },
  { kind: 'assert', selector: '.mask .dialog .dlg-text', text: '192.168.1.104' },
  { kind: 'shot', file: '05-删除确认.png' },
  { kind: 'click', selector: '.mask .dialog .btn.danger' },
  { kind: 'waitFor', selector: '.cards .srv-card:nth-child(4)', state: 'hidden' },
  { kind: 'shot', file: '06-删除后.png' },
];
