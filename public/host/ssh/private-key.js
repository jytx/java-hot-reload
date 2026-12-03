/**
 * @file 私钥口令的处理（CommonJS，preload 侧共享模块）
 *
 * 私钥可能带口令保护（加密的 OpenSSH 私钥）。这种情况必须同时给出「私钥文件」与
 * 「口令」，缺一个都连不上：ssh2 缺口令时报的是英文的
 * "Encrypted private OpenSSH key detected, but no passphrase given"，
 * 直接透给用户看不懂说的是哪个私钥、该怎么填。
 *
 * 这里提前用 ssh2 自己的解析器判断私钥能否解开，解不开就把原因说清楚：
 * - 私钥是加密的、没填口令 → 提示填口令
 * - 填了口令但不对 → 提示口令可能不对
 * - 私钥文件根本不是私钥 → 提示路径可能选错了
 *
 * 判断依据是 ssh2 的 utils.parseKey：私钥能解开时它返回带 type 的对象，
 * 解不开时返回空对象 —— 与 ssh2 内部用的是同一套解析逻辑，结论一致。
 */

const { utils } = require('ssh2');

/** ssh2 解析私钥失败时的英文提示 → 给用户看的中文 */
const PRIVATE_KEY_ERRORS = [
  {
    pattern: /no passphrase given/i,
    text: '私钥有口令保护，但没有填「私钥口令」',
  },
  {
    pattern: /bad passphrase|decrypt failed|error decrypting/i,
    text: '私钥口令不对',
  },
  {
    pattern: /malformed/i,
    text: '这个文件不是可用的私钥（格式不对或已损坏）',
  },
  {
    pattern: /unsupported cipher|unsupported kdf/i,
    text: '这个私钥的加密算法当前不支持（可用 ssh-keygen 重新生成一份）',
  },
];

/**
 * 把 ssh2 的私钥解析错误翻译成给用户看的中文
 * @param {unknown} err - ssh2 抛出的错误
 * @returns {string | null} 中文说明；认不出时为 null
 */
const describePrivateKeyError = (err) => {
  const message = err instanceof Error ? err.message : String(err);
  // ssh2 把私钥解析的错误包在 "Cannot parse privateKey: <原因>" 里
  const inner = /Cannot parse privateKey: (.*)/i.exec(message);
  const reason = inner === null ? message : inner[1];
  for (const item of PRIVATE_KEY_ERRORS) {
    if (item.pattern.test(reason)) return item.text;
  }
  return null;
};

/**
 * 判断文件是不是私钥：看有没有私钥的头部标记
 *
 * 不靠 parseKey 的结果判断：私钥解不开时它返回空对象，跟「这个文件根本不是私钥」
 * 返回的空对象一模一样，分不出是哪一种，提示就会说错。
 * @param {Buffer} privateKey - 私钥文件内容
 * @returns 是不是私钥文件
 */
const looksLikePrivateKey = (privateKey) => {
  const text = privateKey.toString('utf8');
  return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text);
};

/**
 * 判断 parseKey 的结果是不是解开了的私钥
 * @param {unknown} parsed - parseKey 的返回值
 * @returns 解开了时为 true
 */
const isParsedKey = (parsed) =>
  parsed !== null &&
  typeof parsed === 'object' &&
  'type' in parsed &&
  typeof (/** @type {{type?: unknown}} */ (parsed)).type === 'string';

/**
 * 检查私钥能不能解开，并给出原因
 *
 * 调用时机：读完私钥文件、还没建连接之前 —— 这时给出的话用户一眼就知道该改哪里。
 * @param {Buffer} privateKey - 私钥文件内容
 * @param {string} [passphrase] - 私钥口令
 * @returns {string | null} 有问题时给出中文说明；没问题时为 null
 */
const checkPrivateKey = (privateKey, passphrase) => {
  // 先看是不是私钥：文件都不对时说「不是私钥」，别扯到口令上去
  if (!looksLikePrivateKey(privateKey)) {
    return '这个文件不是私钥（路径可能选错了）';
  }
  /** @type {unknown} */
  let parsed = null;
  try {
    parsed = utils.parseKey(privateKey, passphrase);
  } catch (err) {
    const described = describePrivateKeyError(err);
    return described ?? `私钥解析失败：${err instanceof Error ? err.message : String(err)}`;
  }
  // 能解开时 parseKey 返回带 type 的对象；解不开时返回空对象
  if (!isParsedKey(parsed)) {
    return passphrase ? '私钥口令不对' : '私钥有口令保护，但没有填「私钥口令」';
  }
  return null;
};

module.exports = { checkPrivateKey, describePrivateKeyError, looksLikePrivateKey };
