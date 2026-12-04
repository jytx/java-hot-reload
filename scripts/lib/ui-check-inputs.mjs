/**
 * @file 界面走查的输入类步骤：键盘事件、下拉选项、拖拽文件、拖动元素
 *
 * 从 ui-check-steps.mjs 拆出来（那个文件已接近 300 行的上限）。
 * 四种步骤对应热更新页选文件的三条路径与页面上的拖动：「粘贴路径后回车」要键盘事件、
 * 版本与镜像的下拉要选选项、拖拽选文件要拖放事件、热更新页的分隔条要真实拖动。
 *
 * 关于拖拽的边界：无头环境里没法模拟从操作系统拖入真实文件（那要 Electron 的 webUtils.getPathForFile），
 * 所以 drop 步骤是在页面里构造 DataTransfer 并派发 drop 事件：能验证「拖放处理器被触发、界面有反应」，
 * 取到真实路径仍要在真实宿主里手工验证。
 */

/** @typedef {import('./ui-check-browser.mjs').CdpClient} CdpClient */
/** @typedef {import('./ui-check-steps.mjs').PageContext} PageContext */

/** 键盘事件：key 是 CDP 的 Key 名称，如 Enter、Escape、Tab */
export const runKey = async (/** @type {PageContext} */ ctx, /** @type {{ key: string }} */ step) => {
  const key = step.key;
  const base = {
    key,
    code: key,
    windowsVirtualKeyCode: virtualKeyCodeOf(key),
    nativeVirtualKeyCode: virtualKeyCodeOf(key),
  };
  // keyDown → char（可打印字符才有）→ keyUp：与真实键盘一致的顺序
  await ctx.cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown' });
  if (key.length === 1) {
    await ctx.cdp.send('Input.dispatchKeyEvent', { ...base, type: 'char', text: key });
  }
  await ctx.cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  return `按键 ${key}`;
};

/** 常用键的虚拟键码：CDP 的 dispatchKeyEvent 需要它才能正确触发 keydown / keyup */
const VIRTUAL_KEY_CODES = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  Space: 32,
};

/**
 * 某个键的虚拟键码
 * @param {string} key - 键名
 * @returns {number} 虚拟键码；未知键用 0（单字符按键不需要它）
 */
const virtualKeyCodeOf = (key) => {
  const known = /** @type {Record<string, number>} */ (VIRTUAL_KEY_CODES)[key];
  return known ?? 0;
};

/**
 * 在 <select> 上选中一个选项
 * @param {PageContext} ctx - 执行上下文
 * @param {{ selector: string, value: string }} step - 步骤
 * @returns {Promise<string>} 描述
 */
export const runSelect = async (/** @type {PageContext} */ ctx, /** @type {{ selector: string, value: string }} */ step) => {
  // 选项按 value 匹配，找不到再按文本匹配；选中后派发 change，v-model 才能收到
  const outcome = await ctx.cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const element = document.querySelector(${JSON.stringify(step.selector)});
      if (element === null) return 'no-element';
      if (!(element instanceof HTMLSelectElement)) return 'not-select';
      const wanted = ${JSON.stringify(step.value)};
      const options = [...element.options];
      const target = options.find((option) => option.value === wanted) ?? options.find((option) => option.textContent.trim() === wanted);
      if (target === undefined) return 'no-option:' + options.map((option) => option.value).join(',');
      element.value = target.value;
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return 'ok:' + target.value;
    })()`,
    returnByValue: true,
  });
  const result = String(outcome.result.value ?? '');
  if (!result.startsWith('ok:')) {
    throw new Error(`选择「${step.value}」失败（${step.selector}）：${result}`);
  }
  return `${step.selector} 选中「${step.value}」`;
};

/**
 * 在目标元素上派发一次带文件的拖放
 * @param {PageContext} ctx - 执行上下文
 * @param {{ selector: string, files: string[] }} step - 步骤
 * @returns {Promise<string>} 描述
 */
export const runDrop = async (/** @type {PageContext} */ ctx, /** @type {{ selector: string, files: string[] }} */ step) => {
  const outcome = await ctx.cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const target = document.querySelector(${JSON.stringify(step.selector)});
      if (target === null) return 'no-element';
      const transfer = new DataTransfer();
      for (const name of ${JSON.stringify(step.files)}) {
        transfer.items.add(new File([''], name, { type: 'text/plain' }));
      }
      for (const type of ['dragenter', 'dragover', 'drop']) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
      }
      return 'ok:' + transfer.files.length;
    })()`,
    returnByValue: true,
  });
  const result = String(outcome.result.value ?? '');
  if (!result.startsWith('ok:')) {
    throw new Error(`拖放失败（${step.selector}）：${result}`);
  }
  return `${step.selector} 拖入 ${step.files.length} 个文件`;
};

/**
 * 拖动元素：按住左键往上（或往下）拖 dy 像素后松开
 *
 * 用真实的鼠标事件（CDP Input.dispatchMouseEvent），不是页面里派发合成事件：
 * 分隔条这类交互要的就是真实按下—移动—松开的顺序。
 * @param {PageContext} ctx - 执行上下文
 * @param {{ selector: string, dy: number }} step - 步骤
 * @returns {Promise<string>} 描述
 */
export const runDrag = async (/** @type {PageContext} */ ctx, /** @type {{ selector: string, dy: number }} */ step) => {
  const outcome = await ctx.cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const element = document.querySelector(${JSON.stringify(step.selector)});
      if (element === null) return 'no-element';
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return 'not-visible';
      return 'ok:' + Math.round(box.left + box.width / 2) + ',' + Math.round(box.top + box.height / 2);
    })()`,
    returnByValue: true,
  });
  const result = String(outcome.result.value ?? '');
  if (!result.startsWith('ok:')) {
    throw new Error(`拖动失败（${step.selector}）：${result}`);
  }
  const [x, y] = result.slice(3).split(',').map(Number);
  await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  // 分几步移动：一步到位的拖动有些实现会漏掉中间事件
  const steps = 5;
  for (let index = 1; index <= steps; index += 1) {
    await ctx.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y: y + (step.dy * index) / steps,
      button: 'left',
      buttons: 1,
    });
  }
  await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y + step.dy, button: 'left', buttons: 0, clickCount: 1 });
  return `${step.selector} 拖动 ${step.dy} 像素`;
};
