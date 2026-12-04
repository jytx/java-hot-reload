#!/usr/bin/env node
/**
 * @file 界面走查工具的入口：确保开发服务器在运行，启动无头 Chrome，执行场景脚本并汇总结果
 *
 * 由 scripts/ui-check.sh 调用（check.sh scenario 等同）。浏览器层在 ui-check-browser.mjs，步骤的校验与执行在
 * ui-check-steps.mjs。截图写到 logs/ui-check/<场景名>/；无论成败都会结束 Chrome 并清理临时用户目录，
 * 不弹窗口，不使用日常浏览器的用户目录。
 *
 * 场景名：可以是「场景」（test/ui/<场景>.scenario.mjs），也可以是「组/场景」（test/ui/<组>/<场景>.scenario.mjs）。
 * 各单元把自己的场景放在自己的子目录下，避免 test/ui/ 下几十个文件挤在一起、几个组抢同一个文件名。
 *
 * 步骤契约（场景脚本用 export default […] 或 export const steps = […] 导出；第 1 步必须是 open）：
 *   { kind: 'open', query: { tab?: string, scenario?: string, … } }   打开 http://127.0.0.1:3103/?<query>，等到 load 事件。
 *                                            同一个参数要给多个值时（如 pick 表示多选的文件）写成字符串数组
 *   { kind: 'click', selector }              先等元素可见，再在元素中心发真实的鼠标点击
 *   { kind: 'type', selector, text }        先等元素可见，聚焦并全选后输入（即替换原内容）
 *   { kind: 'waitFor', selector, state: 'visible' | 'hidden', timeoutMs? }   等元素出现 / 消失，timeoutMs 默认 5000
 *   { kind: 'waitMs', ms }                  固定等待
 *   { kind: 'assert', selector }            断言元素存在
 *   { kind: 'assert', selector, text }      断言元素的可见文本（innerText）包含 text
 *   { kind: 'shot', file }                  截图存为 logs/ui-check/<场景名>/<file>（1600×1320 像素）
 *   { kind: 'key', key }                     按一个键（Enter / Tab / Escape…，CDP 的 Key 名称）
 *   { kind: 'select', selector, value }      在 <select> 上选中一个选项（按 value 或选项文本）
 *   { kind: 'drop', selector, files }        在目标元素上派发一次带文件的拖放（files 是文件名数组）
 * 场景脚本还可以导出 ignoreErrorPaths: string[]，声明「本场景不关心哪些来源文件」：
 * 那些文件引起的控制台错误与资源加载失败不计入失败（并行开发时别组的页面出错不影响本组的走查）。
 * open 只等到 load 事件；页面里异步渲染出来的内容，请在其后用 waitFor 等待。
 * 断言失败、等待超时会停在出错的那一步。控制台错误（console.error、未捕获异常、资源加载失败等）不打断执行，
 * 跑完后一并报告并注明发生在哪一步期间；浏览器自动请求 /favicon.ico 得到 404 不算页面错误。
 *
 * 退出码：0 通过；1 场景未通过（断言失败 / 等待超时 / 步骤执行出错 / 有控制台错误）；
 *        2 用法或环境问题（场景脚本缺失或格式不对、Chrome 不存在、开发服务器起不来、Chrome 启动失败）。
 */
import { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { assertChromeInstalled, createErrorCollector, launchChrome } from './ui-check-browser.mjs';
import { DEV_ORIGIN, runSteps } from './ui-check-steps.mjs';
import { normalizeSteps } from './ui-check-contract.mjs';

// ---------------- 常量 ----------------
const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** 最后一步之后留一小段时间，让尾随而至的异步错误也能被记到 */
const TAIL_GRACE_MS = 300;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

/** @typedef {{ readonly errors: PageError[], readonly failure: StepFailure | null }} ScenarioResult */
/** @typedef {import('./ui-check-browser.mjs').PageError} PageError */
/** @typedef {import('./ui-check-steps.mjs').Step} Step */
/** @typedef {import('./ui-check-steps.mjs').StepFailure} StepFailure */
/** @typedef {{ default?: unknown, steps?: unknown, ignoreErrorPaths?: unknown }} ScenarioModule */

// ---------------- 准备工作 ----------------
/**
 * 场景脚本可以用 ignoreErrorPaths 导出声明「本场景不关心哪些来源文件」：
 * 那些文件引起的控制台错误与资源加载失败不计入失败。与 check.sh types 按路径片段过滤是同一个思路，
 * 供并行开发时「别组还没写完的页面不影响我的走查」用。
 * @param {unknown} raw - 场景脚本导出的值
 * @returns {string[]} 来源路径片段列表（不合法时为空数组）
 */
const normalizeIgnorePaths = (raw) => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('ignoreErrorPaths 必须是字符串数组');
  return raw.map((item) => {
    if (typeof item !== 'string') throw new Error('ignoreErrorPaths 的每一项都必须是字符串');
    return item;
  });
};

/**
 * 找到场景脚本的路径。
 *
 * 场景名有两种写法：
 * - 「场景」（如 smoke）：先找 test/ui/<场景>.scenario.mjs；根目录没有就在各个子目录里找唯一匹配
 *   （各单元把自己的场景放在 test/ui/<组>/ 下，短名调用照样能用）；命中多个就报错，让调用方写全名。
 * - 「组/场景」（如 hot/hot-prod）：直接找 test/ui/<组>/<场景>.scenario.mjs。
 * 每一段只允许字母、数字、下划线、连字符，不允许 '..'，防止路径穿越。
 * @param {string} name - 场景名
 * @returns {string} 场景脚本的绝对路径
 */
const resolveScenarioFile = (/** @type {string} */ name) => {
  const segments = name.split('/');
  if (segments.length > 2 || segments.some((item) => !/^[A-Za-z0-9_-]+$/.test(item))) {
    throw new Error(`场景名只能是「场景」或「组/场景」，每段只允许字母、数字、下划线、连字符：${name}`);
  }
  const uiDir = path.join(PLUGIN_DIR, 'test/ui');
  const direct = path.join(uiDir, `${name}.scenario.mjs`);
  if (existsSync(direct)) return direct;
  if (segments.length === 2) {
    throw new Error(`找不到场景脚本：${path.relative(PLUGIN_DIR, direct)}`);
  }
  // 短名：根目录没有，就在子目录里找唯一匹配
  const candidates = existsSync(uiDir)
    ? fs
        .readdirSync(uiDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(uiDir, entry.name, `${name}.scenario.mjs`))
        .filter((file) => existsSync(file))
    : [];
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const list = candidates.map((file) => path.relative(uiDir, file)).join('、');
    throw new Error(`场景名「${name}」在多个子目录下都有，请写全名：${list}`);
  }
  throw new Error(`找不到场景脚本：${path.relative(PLUGIN_DIR, direct)}`);
};

/**
 * 读场景脚本导出的步骤。
 * @param {string} name - 场景名（可含一级组名）
 * @returns {Promise<{steps: import('./ui-check-steps.mjs').Step[], ignoreErrorPaths: string[]}>} 步骤与忽略名单
 */
const loadScenario = async (/** @type {string} */ name) => {
  const file = resolveScenarioFile(name);
  const exported = /** @type {ScenarioModule} */ (await import(pathToFileURL(file).href));
  return {
    steps: normalizeSteps(exported.steps ?? exported.default),
    ignoreErrorPaths: normalizeIgnorePaths(exported.ignoreErrorPaths),
  };
};

/** 确认开发服务器在运行：先探一下 3103（不管它是被谁启动的），没有响应再交给 dev-server.sh 后台拉起 */
const ensureDevServer = async () => {
  const up = await fetch(DEV_ORIGIN, { signal: AbortSignal.timeout(1000) }).then((response) => response.ok).catch(() => false);
  if (up) { console.log(`[ui-check] 开发服务器已在运行：${DEV_ORIGIN}`); return; }
  // start 会等到端口真正可访问才返回成功，已启动时直接成功；它的提示原样透给调用方
  const started = spawnSync('bash', [path.join(PLUGIN_DIR, 'scripts/dev-server.sh'), 'start'], { cwd: PLUGIN_DIR, stdio: 'inherit' });
  if (started.status !== 0) throw new Error(`开发服务器没能启动（dev-server.sh 退出码 ${started.status ?? started.signal}），详见 logs/dev.log`);
};

// ---------------- 主流程 ----------------
/**
 * 启动无头 Chrome、执行步骤，返回收集到的页面错误与第一步的失败；无论成败都先收尾（结束 Chrome、清理临时目录）再返回
 * @param {Step[]} steps
 * @param {string} shotDir
 * @param {readonly string[]} ignoreErrorPaths 忽略的来源路径片段
 * @returns {Promise<ScenarioResult>}
 */
const runScenario = async (steps, shotDir, ignoreErrorPaths) => {
  // 被信号打断时按惯例以 128 + 信号值退出，Chrome 与临时目录由浏览器层在进程退出那一刻兜底收尾。
  // 处理必须先于启动 Chrome 注册：没有处理器时信号走的是操作系统的默认行为，进程当场消失，什么都来不及收尾
  const onSignal = (/** @type {NodeJS.Signals} */ signal) => { process.exit(128 + (signal === 'SIGINT' ? 2 : 15)); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const browser = launchChrome();
  try {
    const cdp = await browser.connect();
    const collector = createErrorCollector(cdp, ignoreErrorPaths);
    const failure = await runSteps({ cdp, shotDir, collector }, steps);
    await delay(TAIL_GRACE_MS);
    return { errors: collector.errors, failure };
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await browser.close();
  }
};

const main = async () => {
  const name = process.argv[2];
  if (process.argv.length !== 3 || name === undefined) throw new Error('用法：scripts/ui-check.sh <场景名>');
  assertChromeInstalled();
  // 先校验场景，再启动开发服务器与 Chrome：场景写错时不留下已经拉起的进程
  const { steps, ignoreErrorPaths } = await loadScenario(name);
  await ensureDevServer();
  const shotDir = path.join(PLUGIN_DIR, 'logs/ui-check', name);
  mkdirSync(shotDir, { recursive: true });
  const startedAt = Date.now();
  console.log(`[ui-check] ${new Date().toLocaleString('zh-CN', { hour12: false })} 场景 ${name}：共 ${steps.length} 步，截图目录 ${path.relative(PLUGIN_DIR, shotDir)}/`);
  if (ignoreErrorPaths.length > 0) {
    console.log(`[ui-check] 忽略这些来源文件的错误：${ignoreErrorPaths.join('、')}`);
  }
  const { errors, failure } = await runScenario(steps, shotDir, ignoreErrorPaths);
  const seconds = `耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`;
  for (const error of errors) console.error(`  ! ${error.where} 期间${error.kind}：${error.text}`);
  if (failure !== null) {
    console.error(`[ui-check] 场景未通过（${seconds}）：${failure.step}：${failure.reason}`);
    process.exitCode = EXIT_FAILED;
    return;
  }
  if (errors.length > 0) {
    console.error(`[ui-check] 场景未通过（${seconds}）：${steps.length} 步都执行了，但有 ${errors.length} 条控制台错误或未捕获异常`);
    process.exitCode = EXIT_FAILED;
    return;
  }
  console.log(`[ui-check] 通过（${seconds}）：${steps.length} 步全部成功，没有控制台错误与未捕获异常`);
};

// 被当作模块导入时不执行（便于别处复用步骤层与浏览器层），作为命令入口直接运行时才执行
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((/** @type {unknown} */ error) => {
    console.error(`[ui-check] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = EXIT_USAGE;
  });
}
