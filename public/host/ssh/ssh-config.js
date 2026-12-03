/**
 * @file ssh2 连接配置构建（CommonJS，preload 侧共享模块）
 *
 * 来源：复制自 ssh-reverse-proxy/public/host/ssh-config.js。两个插件各自是独立仓库，无法共享代码，
 * 所以复制一份。本插件多了主机密钥校验：连接配置上的 hostVerifier / hostHash 不在这里设，
 * 由 connection.js 在每次连接时按主机指纹库装上（见 known-hosts.js）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkPrivateKey } = require('./private-key.js');

/**
 * 插件侧的服务器配置（渲染进程传入，结构见 src/types/config.ts 的 ServerConfig）
 * @typedef {object} ServerConfigLike
 * @property {string} host
 * @property {number} port
 * @property {string} username
 * @property {string} [startText] 开始时发送的文本：切换到另一个用户执行远端命令（如 su - appuser）
 * @property {'password' | 'privateKey'} authType
 * @property {string} password
 * @property {string} privateKeyPath
 * @property {string} passphrase
 */

/**
 * ssh2 Client#connect 的配置
 * @typedef {object} SshConnectConfig
 * @property {string} host
 * @property {number} port
 * @property {string} username
 * @property {number} keepaliveInterval
 * @property {number} readyTimeout
 * @property {string} [password] 密码认证时才有
 * @property {Buffer} [privateKey] 私钥认证时才有
 * @property {string} [passphrase] 私钥有口令时才有
 * @property {string} [hostHash] 主机密钥指纹的哈希算法（connection.js 设为 sha256）
 * @property {(fingerprint: string) => boolean} [hostVerifier] 主机密钥校验：返回 false 拒绝连接（connection.js 装上）
 */

/**
 * 展开 ~/ 前缀为本机用户目录
 * @param {string} p - 原始路径
 * @returns {string} 展开后的路径
 */
const expandPath = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

/**
 * 由插件侧服务器配置构建 ssh2 连接配置（认证信息二选一）
 * keepalive 60s 等价 ServerAliveInterval=60
 * @param {ServerConfigLike} config - 插件侧服务器配置
 * @returns {SshConnectConfig} ssh2 Client#connect 配置
 * @throws {Error} 私钥模式下私钥文件不可读，或私钥解不开（缺口令 / 口令不对 / 不是私钥）
 */
const buildSshConfig = (config) => {
  /** @type {SshConnectConfig} */
  const sshConfig = {
    host: config.host,
    port: config.port,
    username: config.username,
    keepaliveInterval: 60000,
    readyTimeout: 20000,
  };
  if (config.authType === 'password') {
    sshConfig.password = config.password;
  } else {
    try {
      sshConfig.privateKey = fs.readFileSync(expandPath(config.privateKeyPath));
    } catch (err) {
      throw new Error(`私钥读取失败（${config.privateKeyPath}）：${err instanceof Error ? err.message : String(err)}`);
    }
    // 私钥能不能解开在这里就查清楚：ssh2 是在 connect() 里才解析私钥的，
    // 那时抛的是英文错误（"Encrypted private OpenSSH key detected, but no passphrase given"），
    // 用户看到既不知道说的是哪个私钥、也不知道该填哪里
    const problem = checkPrivateKey(sshConfig.privateKey, config.passphrase);
    if (problem !== null) {
      throw new Error(`私钥不可用（${config.privateKeyPath}）：${problem}`);
    }
    if (config.passphrase) sshConfig.passphrase = config.passphrase;
  }
  return sshConfig;
};

module.exports = { buildSshConfig };
