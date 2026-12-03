/**
 * @file HTTPS 客户端（CommonJS，preload 侧）：Node 的 https 实现，支持跟随重定向与 HTTP 代理
 *
 * 宿主 Node 16 没有 fetch，下载自己实现（实施约定 §4、§5.7）：
 * - 重定向最多跟随 5 次（阿里云镜像会 302 到 maven.aliyun.com）
 * - 走代理时先与代理建 CONNECT 隧道，再在隧道上完成 TLS 握手与请求
 * - 文件下载按数据块回报进度，供 hr:download 事件推送
 *
 * 只支持 https：插件用到的官方版本接口与三个镜像地址都是 https，
 * 明文 http 既没有代理可用性（CONNECT 隧道对 http 目标没有意义），也没有实际需求。
 */

const https = require('https');
const tls = require('tls');
const { URL } = require('url');
const { openTunnel } = require('./proxy.js');

/** 跟随重定向最多几次 */
const MAX_REDIRECTS = 5;

/** 请求头里的 User-Agent：写清楚是谁在下载，方便镜像站点排查 */
const USER_AGENT = 'java-hot-reload/0.1 (ztools plugin)';

/** 需要跟随重定向的状态码 */
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/**
 * HTTP 客户端：发请求的能力做成可注入的依赖，单测用假实现替换
 * @typedef {object} HttpClient
 * @property {(url: string, proxy: string | null) => Promise<string>} getText - 取回文本（跟随重定向）
 * @property {(url: string, proxy: string | null, onProgress: (received: number, total: number) => void) => Promise<{content: Buffer, total: number}>} getFile - 取回二进制（按数据块回报进度）
 */

/**
 * 一次响应的结果
 * @typedef {object} HttpResult
 * @property {number} statusCode - 状态码
 * @property {string} location - 重定向目标（没有则空串）
 * @property {number} contentLength - Content-Length（服务端没给时为 0）
 * @property {Buffer} content - 响应体
 */

/**
 * 发一次请求（不跟随重定向）
 * @param {string} url - 目标地址
 * @param {string | null} proxy - HTTP 代理地址，不用代理时传 null
 * @param {number} timeoutMs - 本次请求的总超时上限（毫秒）
 * @param {number} maxBytes - 响应体大小上限（字节）
 * @param {(received: number, total: number) => void} onProgress - 进度回调
 * @returns {Promise<HttpResult>} 响应
 */
const requestOnce = async (url, proxy, timeoutMs, maxBytes, onProgress) => {
  let target;
  try {
    target = new URL(url);
  } catch {
    throw new Error(`地址不合法：${url}`);
  }
  if (target.protocol !== 'https:') {
    throw new Error(`只支持 https 地址：${url}`);
  }
  const deadline = Date.now() + timeoutMs;
  const port = target.port === '' ? 443 : Number.parseInt(target.port, 10);
  // 走代理时先建隧道：隧道里的 TLS 握手要用目标主机名做 SNI
  const tunnel = proxy === null ? null : await openTunnel(proxy, target.hostname, port, timeoutMs);
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    if (tunnel !== null) tunnel.destroy();
    throw new Error(`请求超过 ${timeoutMs}ms 没有结束：${url}`);
  }

  /** @type {import('https').RequestOptions} */
  const requestOptions = {
    method: 'GET',
    host: target.hostname,
    port,
    path: `${target.pathname}${target.search}`,
    servername: target.hostname,
    headers: { 'user-agent': USER_AGENT, accept: '*/*' },
  };
  if (tunnel !== null) {
    requestOptions.createConnection = (_options, oncreate) => {
      // 在隧道上做 TLS 握手：servername 必须是目标主机名，否则证书校验过不去
      const socket = tls.connect({ socket: tunnel, servername: target.hostname });
      oncreate(null, socket);
      return undefined;
    };
  }

  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let received = 0;
    let contentLength = 0;
    let settled = false;
    const timer = setTimeout(() => {
      fail(new Error(`请求超过 ${timeoutMs}ms 没有结束：${url}`));
      req.destroy();
    }, remainingMs);

    /**
     * 失败收尾
     * @param {Error} err - 错误
     */
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    /**
     * 成功收尾
     * @param {HttpResult} result - 响应
     */
    const succeed = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const req = https.request(requestOptions, (res) => {
      const status = res.statusCode ?? 0;
      const location = String(res.headers.location ?? '');
      const lengthHeader = res.headers['content-length'];
      const parsedLength = lengthHeader === undefined ? 0 : Number.parseInt(String(lengthHeader), 10);
      contentLength = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : 0;
      if (contentLength > maxBytes) {
        fail(new Error(`响应超过大小上限 ${maxBytes} 字节：${url}`));
        res.destroy();
        return;
      }
      res.on('data', (chunk) => {
        if (settled) return;
        if (received + chunk.length > maxBytes) {
          fail(new Error(`响应超过大小上限 ${maxBytes} 字节：${url}`));
          req.destroy();
          return;
        }
        chunks.push(chunk);
        received += chunk.length;
        onProgress(received, contentLength);
      });
      res.on('end', () => {
        succeed({ statusCode: status, location, contentLength, content: Buffer.concat(chunks) });
      });
      res.on('error', (err) => fail(err));
    });
    req.on('error', (err) => fail(err));
    req.setTimeout(remainingMs, () => {
      req.destroy(new Error(`请求超过 ${remainingMs}ms 没有结束：${url}`));
    });
    req.end();
  });
};

/**
 * 跟随重定向：把「发一次请求」做成参数，单测就能覆盖整条重定向链
 * @param {(url: string) => Promise<HttpResult>} requestOnce - 发一次请求（不跟随重定向）
 * @param {string} url - 起始地址
 * @param {number} maxRedirects - 最多跟随几次
 * @returns {Promise<HttpResult>} 最终响应
 */
const followRedirects = async (requestOnce, url, maxRedirects) => {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const result = await requestOnce(current);
    if (!REDIRECT_STATUS.has(result.statusCode) || result.location === '') return result;
    current = new URL(result.location, current).toString();
  }
  throw new Error(`重定向次数超过 ${maxRedirects} 次：${url}`);
};

/**
 * 请求并跟随重定向
 * @param {string} url - 起始地址
 * @param {string | null} proxy - HTTP 代理地址，不用代理时传 null
 * @param {number} timeoutMs - 整条重定向链的总超时上限（毫秒）
 * @param {number} maxBytes - 单个响应体大小上限（字节）
 * @param {(received: number, total: number) => void} onProgress - 进度回调
 * @returns {Promise<HttpResult>} 最终响应
 */
const requestFollowing = async (url, proxy, timeoutMs, maxBytes, onProgress) => {
  const deadline = Date.now() + timeoutMs;
  /** 前面几跳已经收到的字节数：重定向后进度不能从头再来 */
  let base = 0;
  const send = async (/** @type {string} */ target) => {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw new Error(`请求超过 ${timeoutMs}ms 没有结束：${url}`);
    const result = await requestOnce(target, proxy, remainingMs, maxBytes, (received, total) => {
      onProgress(base + received, total);
    });
    base += result.content.length;
    return result;
  };
  return followRedirects(send, url, MAX_REDIRECTS);
};

/**
 * 创建 HTTP 客户端
 * @param {number} timeoutMs - 整次请求的总超时上限（毫秒）
 * @param {number} maxBytes - 响应体大小上限（字节）
 * @returns {HttpClient} 客户端
 */
const createHttpClient = (timeoutMs, maxBytes) => ({
  getText: async (url, proxy) => {
    const result = await requestFollowing(url, proxy, timeoutMs, maxBytes, () => {});
    if (result.statusCode < 200 || result.statusCode >= 300) {
      throw new Error(`请求失败（HTTP ${result.statusCode}）：${url}`);
    }
    return result.content.toString('utf8');
  },
  getFile: async (url, proxy, onProgress) => {
    const result = await requestFollowing(url, proxy, timeoutMs, maxBytes, onProgress);
    if (result.statusCode < 200 || result.statusCode >= 300) {
      throw new Error(`下载失败（HTTP ${result.statusCode}）：${url}`);
    }
    return { content: result.content, total: result.contentLength };
  },
});

module.exports = {
  MAX_REDIRECTS,
  USER_AGENT,
  REDIRECT_STATUS,
  followRedirects,
  createHttpClient,
};
