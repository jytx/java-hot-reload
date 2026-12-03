/**
 * @file 界面走查的步骤契约：作者视角的步骤类型、字段校验与规范化
 *
 * 从 ui-check-steps.mjs 拆出来（那个文件已接近 300 行的上限）：这一段只管「步骤长什么样、怎么校验」，
 * 执行在 ui-check-steps.mjs，输入类步骤的执行在 ui-check-inputs.mjs。
 *
 * 规范化之后，每种规范步骤各有一个执行函数，执行函数内部不带分支。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------- 类型 ----------------
/** @typedef {import('./ui-check-browser.mjs').CdpClient} CdpClient */
/** @typedef {import('./ui-check-browser.mjs').ErrorCollector} ErrorCollector */
/** @template T @typedef {(selector: string) => T} PageFunction 在页面内执行、只接收选择器的函数 */
/** @typedef {{ readonly errorText?: string }} NavigateResult */
/** @typedef {{ readonly result: { readonly value: unknown }, readonly exceptionDetails?: { readonly text: string, readonly exception?: { readonly description?: string } } }} EvaluateResult */
/** @typedef {{ readonly data: string }} ScreenshotResult */

// ---- 场景脚本里写的步骤（作者视角）----
/** @typedef {{ readonly kind: 'open', readonly query: Record<string, string> }} OpenStep */
/** @typedef {{ readonly kind: 'click', readonly selector: string }} ClickStep */
/** @typedef {{ readonly kind: 'type', readonly selector: string, readonly text: string }} TypeStep */
/** @typedef {{ readonly kind: 'waitFor', readonly selector: string, readonly state: 'visible' | 'hidden', readonly timeoutMs?: number }} WaitForInput */
/** @typedef {{ readonly kind: 'waitMs', readonly ms: number }} WaitMsStep */
/** @typedef {{ readonly kind: 'assert', readonly selector: string, readonly text?: string }} AssertInput */
/** @typedef {{ readonly kind: 'shot', readonly file: string }} ShotStep */
/** @typedef {{ readonly kind: 'key', readonly key: string }} KeyStep */
/** @typedef {{ readonly kind: 'select', readonly selector: string, readonly value: string }} SelectStep */
/** @typedef {{ readonly kind: 'drop', readonly selector: string, readonly files: string[] }} DropStep */
/** @typedef {OpenStep | ClickStep | TypeStep | WaitForInput | WaitMsStep | AssertInput | ShotStep | KeyStep | SelectStep | DropStep} RawStep */

// ---- 规范化之后的一步（执行视角）----
/** @typedef {{ readonly kind: 'waitForVisible' | 'waitForHidden', readonly selector: string, readonly timeoutMs: number }} WaitForStep */
/** @typedef {{ readonly kind: 'assertExist', readonly selector: string }} AssertExistStep */
/** @typedef {{ readonly kind: 'assertText', readonly selector: string, readonly text: string }} AssertTextStep */
/** @typedef {OpenStep | ClickStep | TypeStep | WaitForStep | WaitMsStep | AssertExistStep | AssertTextStep | ShotStep | KeyStep | SelectStep | DropStep} Step */

/** @typedef {{ readonly cdp: CdpClient, readonly shotDir: string, readonly collector: ErrorCollector }} PageContext 执行步骤时要用的东西 */
/** @typedef {{ readonly step: string, readonly reason: string }} StepFailure 哪一步、什么错误 */

/** 开发服务器的页面地址 */
export const DEV_ORIGIN = 'http://127.0.0.1:3103';
/** 插件根目录 */
export const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** waitFor 没写 timeoutMs 时的默认值（毫秒） */
export const DEFAULT_WAIT_MS = 5000;

// ---------------- 步骤契约：校验与规范化 ----------------
/** 各步骤允许出现的字段；带 ? 的可以不写 */
const ALLOWED_FIELDS = {
  open: ['query'], click: ['selector'], type: ['selector', 'text'],
  waitFor: ['selector', 'state', 'timeoutMs?'], waitMs: ['ms'], assert: ['selector', 'text?'], shot: ['file'],
  key: ['key'], select: ['selector', 'value'], drop: ['selector', 'files'],
};
/** @typedef {keyof typeof ALLOWED_FIELDS} RawKind */
/** 字段名 → typeof 的结果 */
/** @type {Record<string, string>} */
const FIELD_TYPES = { query: 'object', selector: 'string', text: 'string', state: 'string', timeoutMs: 'number', ms: 'number', file: 'string', key: 'string', value: 'string', files: 'array' };

/** @param {unknown} kind @returns {kind is RawKind} */
const isRawKind = (kind) => typeof kind === 'string' && kind in ALLOWED_FIELDS;
const isPositive = (/** @type {unknown} */ value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
export const clip = (/** @type {string} */ text) => (text.length > 120 ? `${text.slice(0, 120)}…` : text);

/** 开发服务器页面的地址：query 原样拼成查询串，键的书写顺序就是地址里的顺序 */
export const buildUrl = (/** @type {Record<string, string>} */ query) => {
  const search = new URLSearchParams(query).toString();
  return search === '' ? `${DEV_ORIGIN}/` : `${DEV_ORIGIN}/?${search}`;
};

/**
 * 字段类型都对之后，再查取值并转成规范步骤
 * @returns {Step}
 */
const canonicalStep = (/** @type {Record<string, unknown>} */ record, /** @type {RawKind} */ kind, /** @type {string} */ at) => {
  const bad = (/** @type {string} */ reason) => new Error(`${at}（${kind}）${reason}`);
  const selector = String(record.selector ?? '');
  switch (kind) {
    case 'open': {
      const query = /** @type {Record<string, unknown>} */ (record.query);
      if (Object.values(query).some((value) => typeof value !== 'string')) throw bad('的 query 的键值必须都是字符串');
      return { kind, query: /** @type {Record<string, string>} */ ({ ...query }) };
    }
    case 'click': return { kind, selector };
    case 'type': return { kind, selector, text: String(record.text) };
    case 'waitFor':
      if (record.state !== 'visible' && record.state !== 'hidden') throw bad("的 state 只能是 'visible' 或 'hidden'");
      if (record.timeoutMs !== undefined && !isPositive(record.timeoutMs)) throw bad('的 timeoutMs 必须是正数');
      return { kind: record.state === 'visible' ? 'waitForVisible' : 'waitForHidden', selector, timeoutMs: Number(record.timeoutMs ?? DEFAULT_WAIT_MS) };
    case 'waitMs':
      if (!isPositive(record.ms)) throw bad('的 ms 必须是正数');
      return { kind, ms: /** @type {number} */ (record.ms) };
    case 'assert':
      return record.text === undefined ? { kind: 'assertExist', selector } : { kind: 'assertText', selector, text: String(record.text) };
    case 'shot': {
      const file = String(record.file);
      if (file === '' || path.basename(file) !== file) throw bad('的 file 必须是不含目录的文件名');
      return { kind, file };
    }
    case 'key': {
      const key = String(record.key);
      if (key === '') throw bad('的 key 不能为空');
      return { kind, key };
    }
    case 'select': return { kind, selector, value: String(record.value) };
    case 'drop': {
      const files = record.files;
      if (!Array.isArray(files) || files.some((item) => typeof item !== 'string')) throw bad('的 files 必须是字符串数组');
      return { kind, selector, files: /** @type {string[]} */ ([...files]) };
    }
  }
};

/** 校验一步的字段并转成规范步骤；问题写进 Error 的 message（第几步、哪个字段） */
const toStep = (/** @type {unknown} */ item, /** @type {number} */ index) => {
  const at = `第 ${index + 1} 步`;
  if (typeof item !== 'object' || item === null) throw new Error(`${at}不是对象`);
  const record = /** @type {Record<string, unknown>} */ (item);
  const kind = record.kind;
  if (!isRawKind(kind)) throw new Error(`${at}的 kind 不受支持：${String(kind)}（可用：${Object.keys(ALLOWED_FIELDS).join(' / ')}）`);
  const allowed = ALLOWED_FIELDS[kind].map((field) => field.replace(/\?$/, ''));
  const unknown = Object.keys(record).find((key) => key !== 'kind' && !allowed.includes(key));
  if (unknown !== undefined) throw new Error(`${at}（${kind}）不支持字段 ${unknown}，可用：${ALLOWED_FIELDS[kind].join(' / ')}`);
  for (const field of allowed) {
    const value = record[field];
    // 可选与否跟着步骤走：text 对 assert 可选，对 type 必填
    const optional = ALLOWED_FIELDS[kind].includes(`${field}?`);
    if (value === undefined && optional) continue;
    if (value === null || typeof value !== FIELD_TYPES[field]) throw new Error(`${at}（${kind}）的 ${field} 必须是${FIELD_TYPES[field]}`);
  }
  return canonicalStep(record, kind, at);
};

/**
 * 校验场景脚本导出的步骤数组并转成规范步骤
 * @param {unknown} exported 场景模块导出的内容
 * @returns {Step[]}
 */
export const normalizeSteps = (exported) => {
  if (!Array.isArray(exported)) throw new Error('场景脚本必须导出一个步骤数组（export default […] 或 export const steps = […]）');
  const steps = exported.map((/** @type {unknown} */ item, /** @type {number} */ index) => toStep(item, index));
  if (steps.length === 0) throw new Error('场景脚本一个步骤都没有');
  if (steps[0].kind !== 'open') throw new Error('第 1 步必须是 open：页面初始是 about:blank，要先打开开发服务器页面');
  return steps;
};

/** 日志里一步的写法：kind 加上其余字段的 JSON，例如 click {"selector":".tab:nth-child(2)"} */
export const describeStep = (/** @type {Step} */ step) =>
  `${step.kind} ${JSON.stringify(Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'kind')))}`;
