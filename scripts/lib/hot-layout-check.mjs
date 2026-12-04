/**
 * @file 热更新页布局回归检查：在 800×660 无头 Chrome 中执行真实假宿主链路，核对日志区可见性与滚动位置
 *
 * 由 scripts/check-hot-layout.sh 调用。复用 ui-check 的独立临时 Chrome，不弹窗口、不碰日常浏览器。
 * 检查三种状态：普通成功、失败即停、生产确认后成功。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { launchChrome } from './ui-check-browser.mjs';

/** @typedef {import('./ui-check-browser.mjs').CdpClient} CdpClient */
/** @typedef {import('./ui-check-browser.mjs').Browser} Browser */
/** @typedef {'default' | 'fail' | 'prod'} LayoutScenario */
/** @typedef {{ readonly result: { readonly value?: unknown }, readonly exceptionDetails?: { readonly text: string } }} EvaluateOutcome */

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_ORIGIN = 'http://127.0.0.1:3103';
const JAVA_FILE = '/Users/dev/code/demo-project/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java';
const WAIT_MS = 30000;

/** 解析命令行场景，避免默认参数与隐式行为 */
const parseScenario = (/** @type {string | undefined} */ raw) => {
  if (raw === 'default' || raw === 'fail' || raw === 'prod') return raw;
  throw new Error('用法：node scripts/lib/hot-layout-check.mjs <default|fail|prod>');
};

/** 拼出本次检查的页面地址 */
const pageUrlOf = (/** @type {LayoutScenario} */ scenario) => {
  const query = new URLSearchParams({ pick: JAVA_FILE });
  if (scenario === 'fail') query.set('scenario', 'fail');
  if (scenario === 'prod') query.set('prod', '1');
  return `${DEV_ORIGIN}/?${query.toString()}`;
};

/** 确保开发服务器在运行；已启动时直接复用 */
const ensureDevServer = async () => {
  const up = await fetch(DEV_ORIGIN, { signal: AbortSignal.timeout(1000) })
    .then((response) => response.ok)
    .catch(() => false);
  if (up) return;
  const started = spawnSync('bash', [path.join(PLUGIN_DIR, 'scripts/dev-server.sh'), 'start'], {
    cwd: PLUGIN_DIR,
    stdio: 'inherit',
  });
  if (started.status !== 0) throw new Error(`开发服务器启动失败（退出码 ${started.status ?? started.signal}）`);
};

/** 在页面里执行一段表达式并取回 JSON 值 */
const evaluate = async (/** @type {CdpClient} */ cdp, /** @type {string} */ expression) => {
  const outcome = /** @type {EvaluateOutcome} */ (
    await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  );
  if (outcome.exceptionDetails !== undefined) {
    throw new Error(`页面内执行失败：${outcome.exceptionDetails.text}`);
  }
  return outcome.result.value;
};

/** 轮询页面条件直到成立；超时带上条件文本，避免只报一句“超时” */
const waitFor = async (
  /** @type {CdpClient} */ cdp,
  /** @type {string} */ condition,
  /** @type {string} */ description,
  /** @type {number} */ timeoutMs,
) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await evaluate(cdp, `Boolean(${condition})`))) {
    if (Date.now() >= deadline) throw new Error(`等待超时：${description}`);
    await delay(50);
  }
};

/** 读取布局指标；全部取自真实渲染后的 DOM */
const readMetrics = async (/** @type {CdpClient} */ cdp) => evaluate(cdp, `(() => {
  const content = document.querySelector('.content');
  const panel = document.querySelector('.hot-panel') ?? document.querySelector('.panel');
  const logbox = document.querySelector('.logbox');
  const lines = document.querySelector('.log-lines');
  if (!(content instanceof HTMLElement) || !(panel instanceof HTMLElement) ||
      !(logbox instanceof HTMLElement) || !(lines instanceof HTMLElement)) {
    return { error: '缺少 .content / .panel / .logbox / .log-lines' };
  }
  const contentRect = content.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const logRect = logbox.getBoundingClientRect();
  return {
    viewport: { width: innerWidth, height: innerHeight },
    content: {
      clientHeight: content.clientHeight,
      scrollHeight: content.scrollHeight,
      scrollTop: content.scrollTop,
      top: contentRect.top,
      bottom: contentRect.bottom,
    },
    panel: { clientHeight: panel.clientHeight, scrollHeight: panel.scrollHeight },
    logbox: {
      top: logRect.top,
      bottom: logRect.bottom,
      height: logRect.height,
      fullyVisible: logRect.top >= 0 && logRect.bottom <= innerHeight,
    },
    logLines: {
      clientHeight: lines.clientHeight,
      scrollHeight: lines.scrollHeight,
      scrollTop: lines.scrollTop,
      atBottom: Math.abs(lines.scrollHeight - lines.clientHeight - lines.scrollTop) <= 1,
    },
  };
})()`);

/** 布局指标的最小契约；不依赖具体内容高度，只约束“页面不撑高、日志可见、内部滚底” */
const assertMetrics = (/** @type {unknown} */ raw) => {
  if (typeof raw !== 'object' || raw === null) throw new Error('布局指标不是对象');
  const metrics = /** @type {Record<string, unknown>} */ (raw);
  if (typeof metrics.error === 'string') throw new Error(metrics.error);
  const viewport = /** @type {Record<string, unknown>} */ (metrics.viewport);
  const content = /** @type {Record<string, unknown>} */ (metrics.content);
  const panel = /** @type {Record<string, unknown>} */ (metrics.panel);
  const logbox = /** @type {Record<string, unknown>} */ (metrics.logbox);
  const logLines = /** @type {Record<string, unknown>} */ (metrics.logLines);
  if (viewport.width !== 800 || viewport.height !== 660) throw new Error(`视口不是 800×660：${JSON.stringify(viewport)}`);
  if (Number(content.scrollHeight) > Number(content.clientHeight) + 1) {
    throw new Error(`内容区仍被撑高：clientHeight=${content.clientHeight}，scrollHeight=${content.scrollHeight}`);
  }
  if (Number(panel.scrollHeight) > Number(panel.clientHeight) + 1) {
    throw new Error(`热更新面板仍被撑高：clientHeight=${panel.clientHeight}，scrollHeight=${panel.scrollHeight}`);
  }
  if (logbox.fullyVisible !== true) throw new Error(`日志区未完整落在视口内：${JSON.stringify(logbox)}`);
  // 日志区的保底高度：布局改成「步骤区按内容、执行区保底」之后，日志区高度随步骤内容变化，
  // 这里守住的是「还能看到几行日志」，不是「日志区要很大」
  if (Number(logbox.height) < 90) throw new Error(`日志区高度不足：${logbox.height}`);
  if (logLines.atBottom !== true) throw new Error(`日志区没有停在最新一行：${JSON.stringify(logLines)}`);
};

/** 启动检查浏览器；无论成功失败都收尾 */
const run = async () => {
  const scenario = parseScenario(process.argv[2]);
  await ensureDevServer();
  /** @type {Browser} */
  const browser = launchChrome();
  try {
    const cdp = await browser.connect();
    await cdp.send('Page.navigate', { url: pageUrlOf(scenario) });
    await waitFor(cdp, `document.querySelector('.dropzone .btn') !== null`, '文件选择区出现', WAIT_MS);
    await evaluate(cdp, `document.querySelector('.dropzone .btn')?.click()`);
    // 选完文件只列出服务器，勾选（或点「全选」）才会探测
    await waitFor(cdp, `document.querySelector('.card.nodes .srv') !== null`, '服务器列表出现', WAIT_MS);
    await evaluate(cdp, `document.querySelector('[data-action="select-all"]')?.click()`);
    await waitFor(cdp, `document.querySelector('.card.nodes .node') !== null`, '目标节点探测完成', WAIT_MS);
    await evaluate(cdp, `document.querySelector('[data-action="run"]')?.click()`);
    await waitFor(
      cdp,
      `document.querySelector('.resultbar') !== null || document.querySelector('.mask .dialog') !== null`,
      '执行结果或生产确认框出现',
      WAIT_MS,
    );
    if (await evaluate(cdp, `document.querySelector('.mask [data-action="confirm"]') !== null`)) {
      await evaluate(cdp, `document.querySelector('.mask [data-action="confirm"]')?.click()`);
    }
    await waitFor(cdp, `document.querySelector('.resultbar') !== null`, '执行结果条出现', WAIT_MS);
    await delay(80);
    const metrics = await readMetrics(cdp);
    console.log(JSON.stringify(metrics, null, 2));
    assertMetrics(metrics);
    console.log(`[hot-layout] 通过：${scenario} 场景页面无撑高，日志区完整可见且停在最新一行`);
  } finally {
    await browser.close();
  }
};

run().catch((/** @type {unknown} */ error) => {
  console.error(`[hot-layout] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
