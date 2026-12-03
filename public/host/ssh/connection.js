/**
 * @file SSH 连接（CommonJS，preload 侧共享模块）：临时连接与测试连接
 *
 * 来源：复制自 ssh-reverse-proxy/public/host/exec-channel.js（两个插件各自是独立仓库，无法共享代码），
 * 并按实施约定 §5.1 补上了连接超时与「远端正常断开时 promise 也要落定」。
 *
 * 每次连接都带主机密钥校验（known-hosts.js）：ssh2 默认接受任何主机密钥，密码会发给冒充者。
 * 校验在握手阶段、认证之前进行，指纹对不上时连接直接断开，密码不会发出去。
 */

const { Client } = require('ssh2');
const { buildSshConfig } = require('./ssh-config.js');
const { resolveTimeout } = require('./exec.js');
const { shellQuote } = require('./shell-quote.js');
const { wrapCommand } = require('./command-wrap.js');
const { PLUGIN_DATA_DIR } = require('../local-files.js');
const { createKnownHostsStore, createHostKeyGate } = require('./known-hosts.js');

/** 连接就绪的超时（毫秒），与 ssh-config.js 的 readyTimeout 一致 */
const DEFAULT_CONNECT_TIMEOUT_MS = 20000;

/**
 * 主机指纹库的提供者：默认把指纹放在插件数据目录下。单测换成临时目录，不碰真实的数据目录。
 * 必须是同步的：连接的建立过程里不能多出一个异步间隙，否则「调用后立刻拿 client」的时序会变。
 * @type {() => import('./known-hosts.js').KnownHostsStore}
 */
let hostKeyStoreProvider = () => createKnownHostsStore(PLUGIN_DATA_DIR);

/**
 * 更换主机指纹库的提供者（给单测用）
 * @param {() => import('./known-hosts.js').KnownHostsStore} provider - 新的提供者
 * @returns {void}
 */
const setHostKeyStoreProvider = (provider) => {
  hostKeyStoreProvider = provider;
};

/**
 * 给 ssh2 的连接配置加上主机密钥校验
 * @param {import('./ssh-config.js').SshConnectConfig} sshConfig - 连接配置（会被改写）
 * @param {import('./ssh-config.js').ServerConfigLike} config - 服务器配置
 * @param {import('./known-hosts.js').KnownHostsStore} store - 指纹库
 * @returns {ReturnType<typeof createHostKeyGate>} 这次连接的校验器（事后用它取拒绝原因）
 */
const attachHostKeyGate = (sshConfig, config, store) => {
  const gate = createHostKeyGate(store, config.host, String(config.port));
  sshConfig.hostHash = gate.hostHash;
  sshConfig.hostVerifier = gate.hostVerifier;
  return gate;
};

/**
 * 连接被拒绝或出错时给用户看的原因：主机指纹对不上时用校验器记下的说明，否则用 ssh2 的错误
 * @param {unknown} err - ssh2 报的错
 * @param {ReturnType<typeof createHostKeyGate>} gate - 这次连接的校验器
 * @returns {Error} 给用户看的错误
 */
const connectionErrorOf = (err, gate) => {
  const rejection = gate.rejection();
  if (rejection !== null) return new Error(rejection);
  return err instanceof Error ? err : new Error(String(err));
};

/**
 * 给 client 装上「开始时发送文本」：把每条远端命令包进 su 的 -c 参数。
 *
 * 装在 client 上而不是各个发命令的地方：SSH 的 exec 通道每次都是独立的非交互会话，
 * 没有会话状态，所以切换必须落在「每条命令」上。装在 client 的 exec 上，
 * 上传文件那条路（upload.js 直接调 client.exec）也就一并切了身份。
 * @param {import('./exec.js').SshClient} client - 已就绪的 client
 * @param {import('./ssh-config.js').ServerConfigLike} config - 服务器配置
 * @returns {import('./exec.js').SshClient} 同一个 client（exec 已被包装）
 */
const applyStartText = (client, config) => {
  const startText = typeof config.startText === 'string' ? config.startText : '';
  if (startText.trim() === '') return client;
  const originalExec = client.exec.bind(client);
  // ssh2 的 exec 有 (command, cb) 与 (command, options, cb) 两种签名，两种都要能透传
  client.exec = (command, ...rest) =>
    originalExec(wrapCommand(command, shellQuote, startText), ...rest);
  return client;
};

/**
 * 建立临时连接执行操作后立即断开（测试连接 / 一次性操作）。
 * 连接就绪后若被远端正常断开（不触发 error），promise 也必须落定，不能一直挂着。
 * timeoutMs 可以不传：漏传时用 DEFAULT_CONNECT_TIMEOUT_MS（见 resolveTimeout）
 * @param {import('./ssh-config.js').ServerConfigLike} config - 服务器配置
 * @param {(client: import('./exec.js').SshClient) => Promise<*>} fn - 在 ready 状态下执行的操作
 * @param {number} timeoutMs - 连接与操作的总超时上限（毫秒）
 * @returns {Promise<*>} fn 的返回值
 */
const withTempConnection = (config, fn, timeoutMs) =>
  new Promise((resolve, reject) => {
    const limit = resolveTimeout(timeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
    let sshConfig;
    let gate;
    try {
      sshConfig = buildSshConfig(config);
      gate = attachHostKeyGate(sshConfig, config, hostKeyStoreProvider());
    } catch (err) {
      reject(err);
      return;
    }
    // ssh2 的 Client 类型比这里用到的多，经 unknown 断言成用到的那个形状
    const client = /** @type {import('./exec.js').SshClient} */ (
      /** @type {unknown} */ (new Client())
    );
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        client.end();
      } catch (err) {
        /* 已断开时忽略 */
      }
      reject(new Error(`连接或操作超过 ${limit}ms 没有结束`));
    }, limit);
    /**
     * 落定 promise 的回调
     * @param {() => void} setter - 真正落定的动作
     */
    const finish = (setter) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.end();
      } catch (err) {
        /* 已断开时忽略 */
      }
      setter();
    };
    client.on('ready', () => {
      applyStartText(client, config);
      fn(client).then(
        (value) => finish(() => resolve(value)),
        (err) => finish(() => reject(err)),
      );
    });
    client.on('error', (err) => finish(() => reject(connectionErrorOf(err, /** @type {ReturnType<typeof createHostKeyGate>} */ (gate)))));
    // 远端正常断开：连接就绪后被关掉时 promise 必须落定，否则调用方一直等着
    client.on('close', () => finish(() => reject(new Error('连接被远端关闭'))));
    // ssh2 在 connect() 里解析私钥，解析不了会同步抛异常（口令不对、私钥不是私钥）。
    // 不接住的话这个异常会变成未捕获异常，promise 永不落定 —— 调用方会一直等着，
    // 界面上的「测试连接」永远转圈，看不到任何原因
    try {
      client.connect(sshConfig);
    } catch (err) {
      finish(() => reject(err instanceof Error ? err : new Error(String(err))));
    }
  });

/**
 * 建立连接并等待就绪，返回可复用的 client。
 * 同一台服务器上连续的节点要复用同一条连接（约定 §3.1），所以连接的生命周期由调用方掌握：
 * 用完自己调 disconnect，不要让这里替你断开。
 * @param {import('./ssh-config.js').ServerConfigLike} config - 服务器配置
 * @param {number} timeoutMs - 连接就绪的超时上限（毫秒）
 * @returns {Promise<import('./exec.js').SshClient>} 已就绪的 client
 */
const connect = (config, timeoutMs) =>
  new Promise((resolve, reject) => {
    const limit = resolveTimeout(timeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
    let sshConfig;
    let gate;
    try {
      sshConfig = buildSshConfig(config);
      gate = attachHostKeyGate(sshConfig, config, hostKeyStoreProvider());
    } catch (err) {
      reject(err);
      return;
    }
    const client = /** @type {import('./exec.js').SshClient} */ (
      /** @type {unknown} */ (new Client())
    );
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        client.end();
      } catch (err) {
        /* 已断开时忽略 */
      }
      reject(new Error(`连接超过 ${limit}ms 没有建立`));
    }, limit);
    client.on('ready', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(applyStartText(client, config));
    });
    client.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.end();
      } catch (err) {
        /* 已断开时忽略 */
      }
      reject(connectionErrorOf(err, /** @type {ReturnType<typeof createHostKeyGate>} */ (gate)));
    });
    // 同 withTempConnection：ssh2 解析私钥失败会同步抛异常，不接住的话 promise 永不落定
    try {
      client.connect(sshConfig);
    } catch (err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });

/**
 * 断开连接（已断开时静默忽略）
 * @param {import('./exec.js').SshClient} client - client
 */
const disconnect = (client) => {
  try {
    client.end();
  } catch (err) {
    /* 已断开时忽略 */
  }
};

/**
 * 测试连接：仅验证认证与网络可达，不建立隧道
 * @param {import('./ssh-config.js').ServerConfigLike} config - 服务器配置
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<{ok: boolean}>}
 */
const testConnection = (config, timeoutMs) =>
  withTempConnection(config, async () => ({ ok: true }), timeoutMs);

module.exports = {
  DEFAULT_CONNECT_TIMEOUT_MS,
  setHostKeyStoreProvider,
  withTempConnection,
  connect,
  disconnect,
  testConnection,
};
