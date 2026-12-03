/**
 * @file 已知主机指纹（CommonJS，preload 侧）：首次连接记下服务器的主机密钥指纹，之后不一致就拒绝连接
 *
 * ssh2 默认接受任何主机密钥：地址被劫持、路由被做了手脚或有人在中间冒充时，密码与私钥口令会原样发给对方。
 * 这里按 OpenSSH 的 known_hosts 做「首次信任」（TOFU）：第一次连上某台服务器时把它的指纹记下来，
 * 之后再连同一台（主机 + 端口）时指纹变了就拒绝，并把记录的与这次的两个指纹都告诉用户。
 * 指纹存在插件数据目录下的 known-hosts.json，按「主机:端口」各记一条 sha256 指纹（十六进制）。
 *
 * 两条取舍，如实写在前面：
 * - 文件读不出来（被改坏）时拒绝连接：不知道记过什么，就不能当作没记过；
 * - 首次连接时写不进文件（目录只读等）不拦这次连接，只是下次仍会当作首次；控制台给一条警告。
 *
 * 做不到的事：服务器多了一把别的主机密钥、客户端这次恰好选了另一种算法时，指纹也会被当成变了。
 * 用户确认服务器确实换过密钥后，要手动删掉文件里「主机:端口」那一项再重试；界面上没有「信任新指纹」的入口。
 */

const fs = require('fs');
const path = require('path');

/** 指纹文件名（在插件数据目录下） */
const KNOWN_HOSTS_FILE = 'known-hosts.json';

/**
 * 指纹库
 * @typedef {object} KnownHostsStore
 * @property {string} filePath 指纹文件的绝对路径
 * @property {(host: string, port: string, fingerprint: string) => HostKeyDecision} check 核对一次指纹
 */

/**
 * 核对结果
 * @typedef {object} HostKeyDecision
 * @property {boolean} ok 是否放行
 * @property {string | null} reason 拒绝原因（给用户看）；放行时为 null
 * @property {string | null} warning 放行但要提醒的事（如指纹没能记下来）；没有时为 null
 */

/**
 * 解析指纹文件的内容
 * @param {string} text - 文件内容
 * @param {string} filePath - 文件路径（写进报错）
 * @returns {Record<string, string>} 「主机:端口」→ 指纹
 * @throws {Error} 内容不是合法的对象
 */
const parseKnownHosts = (text, filePath) => {
  if (text.trim() === '') return {};
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`已知主机指纹文件损坏（不是合法的 JSON）：${filePath}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`已知主机指纹文件损坏（内容应是一个对象）：${filePath}`);
  }
  /** @type {Record<string, string>} */
  const entries = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string') entries[key] = value;
  }
  return entries;
};

/**
 * 判断这次看到的主机指纹能不能放行（纯函数）
 * @param {string | undefined} recorded - 上次记下的指纹；没记过时为 undefined
 * @param {string} seen - 这次看到的主机密钥的 sha256 指纹
 * @param {string} label - 「主机:端口」，写进文案
 * @returns {{ok: true, remember: boolean} | {ok: false, reason: string}} 放行时说明要不要记下来；否则给出原因
 */
const judgeHostKey = (recorded, seen, label) => {
  if (recorded === undefined) return { ok: true, remember: true };
  if (recorded === seen) return { ok: true, remember: false };
  return {
    ok: false,
    reason:
      `${label} 的主机密钥与上次连接时记录的不一致，已拒绝连接：可能是服务器重装或换了密钥，也可能有人在冒充这台机器。` +
      `记录的指纹 sha256:${recorded}；这次的指纹 sha256:${seen}。` +
      `确认服务器确实更换过密钥后，删除指纹文件里「${label}」那一项再重试`,
  };
};

/**
 * 建一个基于文件的指纹库
 * @param {string} dataDir - 插件数据目录
 * @returns {KnownHostsStore} 指纹库
 */
const createKnownHostsStore = (dataDir) => {
  const filePath = path.join(dataDir, KNOWN_HOSTS_FILE);
  return {
    filePath,
    /**
     * 核对一次指纹；首次见到的主机顺手记下来
     * @param {string} host - 主机
     * @param {string} port - 端口
     * @param {string} fingerprint - 这次看到的指纹
     * @returns {HostKeyDecision} 核对结果
     */
    check: (host, port, fingerprint) => {
      const label = `${host}:${port}`;
      /** @type {Record<string, string>} */
      let entries;
      try {
        entries = fs.existsSync(filePath) ? parseKnownHosts(fs.readFileSync(filePath, 'utf8'), filePath) : {};
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err), warning: null };
      }
      const judged = judgeHostKey(entries[label], fingerprint, label);
      if (!judged.ok) return { ok: false, reason: `${judged.reason}（指纹文件：${filePath}）`, warning: null };
      if (!judged.remember) return { ok: true, reason: null, warning: null };
      try {
        entries[label] = fingerprint;
        // 数据目录可能还没建（用户从没打开过 Arthas 页时它不存在）
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(filePath, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
        return { ok: true, reason: null, warning: null };
      } catch (err) {
        // 记不下来不影响这次的判断（首次信任），但下次还会当作第一次见到
        return {
          ok: true,
          reason: null,
          warning: `主机指纹没能记下来，下次连接仍会当作首次信任：${filePath}（${err instanceof Error ? err.message : String(err)}）`,
        };
      }
    },
  };
};

/**
 * 给一次连接造主机密钥校验：交给 ssh2 的 hostVerifier / hostHash，以及事后取拒绝原因的函数
 * ssh2 拒绝时只会报一句 Host denied (verification failed)，具体原因从这里取。
 * @param {KnownHostsStore} store - 指纹库
 * @param {string} host - 主机
 * @param {string} port - 端口
 * @returns {{hostHash: string, hostVerifier: (fingerprint: string) => boolean, rejection: () => string | null, warning: () => string | null}} 校验器
 */
const createHostKeyGate = (store, host, port) => {
  /** @type {string | null} */
  let rejection = null;
  /** @type {string | null} */
  let warning = null;
  return {
    hostHash: 'sha256',
    /**
     * ssh2 在握手阶段调用：sha256 指纹以十六进制字符串传进来
     * @param {string} fingerprint - 主机密钥的 sha256 指纹
     * @returns {boolean} 是否接受这台主机
     */
    hostVerifier: (fingerprint) => {
      const decision = store.check(host, port, fingerprint);
      rejection = decision.reason;
      warning = decision.warning;
      if (warning !== null) console.warn(`[java-hot-reload] ${warning}`);
      return decision.ok;
    },
    rejection: () => rejection,
    warning: () => warning,
  };
};

module.exports = { KNOWN_HOSTS_FILE, parseKnownHosts, judgeHostKey, createKnownHostsStore, createHostKeyGate };
