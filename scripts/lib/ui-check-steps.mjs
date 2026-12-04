/**
 * @file 界面走查的步骤层：步骤契约（类型、校验与规范化）与各步骤的执行
 *
 * 场景脚本（test/ui/<场景名>.scenario.mjs）写的是作者视角的步骤（RawStep）。normalizeSteps 校验之后转成规范步骤
 * （Step）：assert 按「有没有 text」拆成 assertExist / assertText，waitFor 按 state 拆成 waitForVisible / waitForHidden，
 * 这样每种规范步骤各有一个执行函数，函数内部不带分支。步骤契约的完整说明见 ui-check.mjs 的文件头。
 * pageXxx 是在页面内执行的函数，经 toString() 送进页面，所以必须自包含。
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runKey, runSelect, runDrop, runDrag } from './ui-check-inputs.mjs';
import { buildUrl, normalizeSteps, describeStep, clip, DEFAULT_WAIT_MS, DEV_ORIGIN, PLUGIN_DIR } from './ui-check-contract.mjs';

// ---------------- 常量 ----------------
export { DEV_ORIGIN };
const POLL_MS = 50;
/** open 等页面 load 事件的上限（开发服务器第一次打开要先编译，比较慢） */
const NAV_MS = 30000;


// ---------------- 在页面内执行的函数 ----------------
/** 命中选择器的元素里是否有可见的：有尺寸，且没有被 visibility 隐藏 */
const pageHasVisible = (/** @type {string} */ selector) => [...document.querySelectorAll(selector)].some((element) => {
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
});
const pageHasElement = (/** @type {string} */ selector) => document.querySelector(selector) !== null;
/** 第一个命中元素的可见文本；没有命中返回 null */
const pageTextOf = (/** @type {string} */ selector) =>
  /** @type {HTMLElement | null} */ (document.querySelector(selector))?.innerText ?? null;
/** 第一个可见元素滚进视口后的中心点（CSS 像素）；没有可见元素返回 null */
const pageCenterOf = (/** @type {string} */ selector) => {
  const element = [...document.querySelectorAll(selector)].find((node) => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  });
  if (element === undefined) return null;
  element.scrollIntoView({ block: 'center', inline: 'center' });
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};
/** 聚焦第一个可见的表单控件并全选其内容，随后输入的文本会替换掉原内容 */
const pageFocus = (/** @type {string} */ selector) => {
  const element = /** @type {HTMLElement | undefined} */ (
    [...document.querySelectorAll(selector)].find((node) => node.getBoundingClientRect().width > 0)
  );
  if (element === undefined) return false;
  element.focus();
  if ('select' in element && typeof element.select === 'function') element.select();
  return document.activeElement === element;
};

// ---------------- 步骤执行 ----------------
/**
 * 在页面里执行 pageFn(selector) 并取回结果；页面内抛出的异常（例如选择器写错）原样报出
 * @template T
 * @param {CdpClient} cdp
 * @param {PageFunction<T>} pageFn
 * @param {string} selector
 * @returns {Promise<T>}
 */
const evaluatePage = async (cdp, pageFn, selector) => {
  const outcome = /** @type {EvaluateResult} */ (await cdp.send('Runtime.evaluate', { expression: `(${pageFn.toString()})(${JSON.stringify(selector)})`, returnByValue: true }));
  const details = outcome.exceptionDetails;
  if (details !== undefined) throw new Error(`页面内执行出错：${(details.exception?.description ?? details.text).split('\n')[0]}`);
  return /** @type {T} */ (outcome.result.value);
};

/** 轮询 pageHasVisible(selector) 直到等于 expected；超时则报错，写明等的是「出现」还是「消失」 */
const waitPage = async (/** @type {CdpClient} */ cdp, /** @type {string} */ selector, /** @type {boolean} */ expected, /** @type {number} */ timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while ((await evaluatePage(cdp, pageHasVisible, selector)) !== expected) {
    if (Date.now() >= deadline) throw new Error(`等待元素${expected ? '出现' : '消失'}超时（${timeoutMs}ms）：${selector}`);
    await delay(POLL_MS);
  }
};

/** 给可能被放弃的等待挂一个空处理：调用方因别的错误提前退出后，它超时拒绝时不会变成未处理的 Promise 拒绝 */
const abandonable = (/** @type {Promise<unknown>} */ promise) => { promise.catch(() => undefined); return promise; };

const runOpen = async (/** @type {PageContext} */ ctx, /** @type {OpenStep} */ step) => {
  const url = buildUrl(step.query);
  // load 事件要赶在导航之前开始等；导航失败时这个等待会被放弃，abandonable 负责收尾
  const loaded = abandonable(ctx.cdp.waitEvent('Page.loadEventFired', NAV_MS));
  const navigation = /** @type {NavigateResult} */ (await ctx.cdp.send('Page.navigate', { url }));
  if (navigation.errorText !== undefined) throw new Error(`打开 ${url} 失败：${navigation.errorText}`);
  await loaded;
  return url;
};

const runClick = async (/** @type {PageContext} */ ctx, /** @type {ClickStep} */ step) => {
  await waitPage(ctx.cdp, step.selector, true, DEFAULT_WAIT_MS);
  const center = await evaluatePage(ctx.cdp, pageCenterOf, step.selector);
  if (center === null) throw new Error(`元素没有可点击的位置：${step.selector}`);
  // 发真实的鼠标事件而不是 element.click()：被遮挡或不可见的元素点不到，悬停与聚焦的表现也与真人操作一致
  for (const type of ['mousePressed', 'mouseReleased']) {
    await ctx.cdp.send('Input.dispatchMouseEvent', { type, x: center.x, y: center.y, button: 'left', clickCount: 1 });
  }
  return `${step.selector} @ ${Math.round(center.x)},${Math.round(center.y)}`;
};

const runType = async (/** @type {PageContext} */ ctx, /** @type {TypeStep} */ step) => {
  await waitPage(ctx.cdp, step.selector, true, DEFAULT_WAIT_MS);
  if (!(await evaluatePage(ctx.cdp, pageFocus, step.selector))) throw new Error(`无法聚焦输入框：${step.selector}`);
  // insertText 相当于输入法上屏：会触发 input 事件，v-model 能收到
  await ctx.cdp.send('Input.insertText', { text: step.text });
  return `${step.selector} ←「${step.text}」`;
};

const runWaitVisible = async (/** @type {PageContext} */ ctx, /** @type {WaitForStep} */ step) => {
  await waitPage(ctx.cdp, step.selector, true, step.timeoutMs);
  return '';
};
const runWaitHidden = async (/** @type {PageContext} */ ctx, /** @type {WaitForStep} */ step) => {
  await waitPage(ctx.cdp, step.selector, false, step.timeoutMs);
  return '';
};
const runWaitMs = async (/** @type {WaitMsStep} */ step) => {
  await delay(step.ms);
  return '';
};

const runAssertExist = async (/** @type {PageContext} */ ctx, /** @type {AssertExistStep} */ step) => {
  if (!(await evaluatePage(ctx.cdp, pageHasElement, step.selector))) throw new Error(`断言失败：页面里没有元素 ${step.selector}`);
  return '';
};

const runAssertText = async (/** @type {PageContext} */ ctx, /** @type {AssertTextStep} */ step) => {
  const text = await evaluatePage(ctx.cdp, pageTextOf, step.selector);
  if (text === null) throw new Error(`断言失败：页面里没有元素 ${step.selector}，读不到文本`);
  if (!text.includes(step.text)) throw new Error(`断言失败：${step.selector} 的文本不包含「${step.text}」，实际是「${clip(text)}」`);
  return '';
};

const runShot = async (/** @type {PageContext} */ ctx, /** @type {ShotStep} */ step) => {
  const shot = /** @type {ScreenshotResult} */ (await ctx.cdp.send('Page.captureScreenshot', { format: 'png' }));
  const file = path.join(ctx.shotDir, step.file);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return path.relative(PLUGIN_DIR, file);
};

/** 执行一步，返回写进日志的补充说明（没有就是空串） */
const runStep = (/** @type {PageContext} */ ctx, /** @type {Step} */ step) => {
  switch (step.kind) {
    case 'open': return runOpen(ctx, step);
    case 'click': return runClick(ctx, step);
    case 'type': return runType(ctx, step);
    case 'waitForVisible': return runWaitVisible(ctx, step);
    case 'waitForHidden': return runWaitHidden(ctx, step);
    case 'waitMs': return runWaitMs(step);
    case 'assertExist': return runAssertExist(ctx, step);
    case 'assertText': return runAssertText(ctx, step);
    case 'shot': return runShot(ctx, step);
    case 'key': return runKey(ctx, step);
    case 'select': return runSelect(ctx, step);
    case 'drop': return runDrop(ctx, step);
    case 'drag': return runDrag(ctx, step);
  }
};

/**
 * 依次执行步骤，返回第一步的失败（没有失败返回 null）。控制台错误不打断执行，由调用方在最后汇总
 * @param {PageContext} ctx
 * @param {Step[]} steps
 * @returns {Promise<StepFailure | null>}
 */
export const runSteps = async (ctx, steps) => {
  for (const [index, step] of steps.entries()) {
    const label = `第 ${index + 1} 步 ${describeStep(step)}`;
    ctx.collector.at(label);
    try {
      const detail = await runStep(ctx, step);
      console.log(`  ✓ ${label}${detail === '' ? '' : ` → ${detail}`}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`  ✗ ${label}：${reason}`);
      return { step: label, reason };
    }
  }
  return null;
};
