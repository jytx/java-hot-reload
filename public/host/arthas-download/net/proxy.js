/**
 * @file HTTP 代理支持（CommonJS，preload 侧）：解析代理地址，并通过 CONNECT 建立到目标主机的隧道
 *
 * 宿主 Node 16 没有 fetch，Node 自带的 https 模块也不认 http_proxy 环境变量，
 * 所以走代理时自己建隧道：先与代理建立 TCP 连接并发 CONNECT 请求，
 * 代理回 200 之后这条连接就是通向目标主机的透明隧道，后续的 TLS 握手与 HTTP 请求都走它。
 *
 * 只支持 https 目标的 CONNECT 隧道：插件用到的三个镜像与官方版本接口都是 https。
 */

const net = require('net');
const { URL } = require('url');

/**
 * 代理地址解析结果
 * @typedef {object} ProxyTarget
 * @property {string} host - 代理主机
 * @property {number} port - 代理端口
 * @property {string | null} authorization - Basic 认证头；无需认证时为 null
 */

/**
 * 解析代理地址：http://127.0.0.1:7890、127.0.0.1:7890、http://user:pw@host:7890 都能认
 * 报错时不回显原地址：地址里带着账号密码（http://user:pw@host），而错误文案会经 hr:download 事件
 * 与返回值一路显示到界面上，日志和截图里也会留下它。
 * @param {string} proxy - 代理地址
 * @returns {ProxyTarget} 代理主机与端口
 * @throws {Error} 地址为空或不合法
 */
const parseProxy = (proxy) => {
  const text = proxy.trim();
  if (text === '') throw new Error('代理地址为空');
  // 没写协议时按 http 代理处理（界面上的默认值就是 http://127.0.0.1:7890）
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) ? text : `http://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error('代理地址不合法，应形如 http://主机:端口 或 主机:端口');
  }
  const port = url.port === '' ? 80 : Number.parseInt(url.port, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('代理端口不合法，应是 1 到 65535 之间的整数');
  }
  /** @type {string | null} */
  let authorization = null;
  if (url.username !== '') {
    try {
      const username = decodeURIComponent(url.username);
      const password = decodeURIComponent(url.password);
      authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    } catch {
      throw new Error('代理认证信息不合法');
    }
  }
  return { host: url.hostname, port, authorization };
};

/**
 * 通过 HTTP 代理建立 CONNECT 隧道
 * @param {string} proxy - 代理地址
 * @param {string} host - 目标主机
 * @param {number} port - 目标端口
 * @param {number} timeoutMs - CONNECT 超时上限（毫秒）
 * @returns {Promise<net.Socket>} 隧道 socket（代理已回 200，可以直接交给 TLS 使用）
 */
const openTunnel = (proxy, host, port, timeoutMs) =>
  new Promise((resolve, reject) => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      reject(new Error('代理 CONNECT 超时参数不合法'));
      return;
    }
    let target;
    try {
      target = parseProxy(proxy);
    } catch (err) {
      reject(err);
      return;
    }
    const socket = net.connect({ host: target.host, port: target.port });
    let settled = false;
    /** CONNECT 响应头之前收到的字节（按 latin1 解码，一个字符就是一个字节，偏移量才对得上） */
    let buffer = '';
    const timer = setTimeout(() => {
      fail(`代理 CONNECT 超过 ${timeoutMs}ms 没有响应（${target.host}:${target.port}）`);
    }, timeoutMs);

    /**
     * 失败收尾：销毁 socket 并以错误拒绝
     * @param {string} message - 错误信息
     */
    const fail = (message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(message));
    };

    /**
     * 收到数据：CONNECT 响应头收满就判定成功或失败
     * @param {Buffer} chunk - 数据块
     */
    const onData = (chunk) => {
      buffer += chunk.toString('latin1');
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      socket.removeListener('data', onData);
      const statusLine = buffer.slice(0, end).split('\r\n')[0] ?? '';
      const status = Number.parseInt(statusLine.split(' ')[1] ?? '', 10);
      if (status !== 200) {
        fail(`代理拒绝建立隧道：${statusLine}`);
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    };

    socket.setNoDelay(true);
    socket.on('error', (err) => {
      // 已经交付给调用方之后的错误由 https 请求自己处理，这里不再重复抛
      if (settled) return;
      fail(`代理连接失败（${target.host}:${target.port}）：${err.message}`);
    });
    socket.on('connect', () => {
      const headers = [`Host: ${host}:${port}`];
      if (target.authorization !== null) headers.push(`Proxy-Authorization: ${target.authorization}`);
      socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
    });
    socket.on('data', onData);
  });

module.exports = { parseProxy, openTunnel };
