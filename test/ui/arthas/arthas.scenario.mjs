/**
 * @file Arthas 页的界面走查：下载区、本地包库、推送安装三块都要能用
 *
 * 由 scripts/ui-check.sh arthas 执行（步骤契约见 scripts/lib/ui-check.mjs 的文件头）。
 * 用开发服务器的假宿主（实施约定 §6）：预置 4 台服务器（前两台已装 3.7.3，后两台没装）、
 * 本地包库里有 3.7.3 与 4.3.6 两个包。
 *
 * 走一遍完整链路：看版本下拉与包库 → 下载一个包库里没有的版本（4.3.5）→ 选它推送 →
 * 推送完各台的结果与「已装版本」的刷新。
 */
export default [
  // 打开开发服务器并直接停在 Arthas 页签
  { kind: 'open', query: { tab: 'arthas' } },
  { kind: 'waitFor', selector: '.panel', state: 'visible' },
  // 版本列表与探测结果都是异步拿到的，等它们到齐再断言
  { kind: 'waitMs', ms: 800 },

  // 下载区：版本下拉（原生 select，与镜像同一套外观）、镜像、代理
  { kind: 'assert', selector: '#arthas-version' },
  // 版本下拉与镜像下拉都是原生 <select>：选项直接参与布局渲染
  { kind: 'assert', selector: '#arthas-version option[value="3.7.3"]', text: '3.7.3' },
  { kind: 'assert', selector: '#arthas-version option[value="__manual__"]', text: '手动输入版本号…' },
  { kind: 'assert', selector: '#arthas-mirror' },
  { kind: 'assert', selector: '#arthas-use-proxy' },
  { kind: 'assert', selector: '#arthas-proxy' },

  // 本地包库：两个包，默认选中下载时间最新的 3.7.3
  { kind: 'assert', selector: '.pkg', text: 'arthas-packaging-3.7.3-bin.zip' },
  { kind: 'assert', selector: '.pkg', text: '18.9 MB' },

  // 推送区：每台服务器显示已装版本与将采取的动作（进场会自动探测一次）
  { kind: 'waitFor', selector: '.push-row', state: 'visible', timeoutMs: 15000 },
  { kind: 'assert', selector: '.push-row', text: '已装 3.7.3，将跳过' },
  // 后两台没装 Arthas：整块列表里能看到安装动作
  { kind: 'assert', selector: '.arthas-push-list', text: '未安装（boot 为 3.x），将安装 3.7.3' },
  { kind: 'shot', file: '01-三块区域.png' },

  // 下载一个本地包库里还没有的版本：4.3.5
  { kind: 'select', selector: '#arthas-version', value: '4.3.5' },
  { kind: 'click', selector: '#arthas-download' },
  // 进度条先出现，再等下载结束、包库刷新
  { kind: 'waitFor', selector: '.progress-line', state: 'visible', timeoutMs: 10000 },
  { kind: 'waitMs', ms: 800 },
  { kind: 'assert', selector: '.pkg', text: 'arthas-packaging-4.3.5-bin.zip' },
  // 进度条走到 100%
  { kind: 'assert', selector: '.progress-line', text: '100%' },

  // 选中新下载的 4.3.5：每台服务器的动作从「跳过」变成「安装」
  { kind: 'click', selector: '.pkg:has(input[value="4.3.5"]) input[type="radio"]' },
  { kind: 'assert', selector: '.push-row', text: '将安装 4.3.5' },

  // 推送到勾选的服务器：目标里有生产服务器，先弹确认框
  { kind: 'click', selector: '#arthas-push' },
  { kind: 'waitFor', selector: '.dialog', state: 'visible', timeoutMs: 10000 },
  { kind: 'assert', selector: '.dialog', text: '192.168.1.103' },
  { kind: 'shot', file: '02-生产环境确认.png' },
  { kind: 'click', selector: '.dialog .btn.primary' },
  // 结果逐台显示（.push-result 是结果徽标，和「生产环境」标记区分开）
  { kind: 'waitFor', selector: '.push-row .push-result', state: 'visible', timeoutMs: 10000 },
  { kind: 'waitMs', ms: 800 },
  { kind: 'assert', selector: '.push-row .push-result', text: '已安装' },
  // 装完重新探测，已装版本跟着刷新：这次会跳过
  { kind: 'assert', selector: '.push-row', text: '已装 4.3.5，将跳过' },
  { kind: 'shot', file: '03-推送完成.png' },

  // 手填版本号：下拉里选「手动输入版本号…」后出现输入框，填完回车生效
  { kind: 'select', selector: '#arthas-version', value: '__manual__' },
  { kind: 'waitFor', selector: '#arthas-version-manual', state: 'visible' },
  { kind: 'type', selector: '#arthas-version-manual', text: '3.6.0' },
  { kind: 'key', key: 'Enter' },
  // 手填的版本不在官方列表里，下拉里要能看到它（否则框会显示成空白）
  { kind: 'assert', selector: '#arthas-version option[value="3.6.0"]', text: '3.6.0' },
  { kind: 'assert', selector: '#arthas-version', text: '3.6.0' },
  { kind: 'shot', file: '04-手填版本号.png' },
];
