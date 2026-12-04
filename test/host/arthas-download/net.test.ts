/**
 * @file 网络层测试：代理地址解析、CONNECT 隧道、重定向链
 *
 * 隧道用手写的假代理服务器验证：它回 200 之后这条连接就该是通的。
 * 重定向链用假的「发一次请求」验证：不依赖外网。
 */
import { EventEmitter } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import https from 'node:https';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProxy, openTunnel } from '../../../public/host/arthas-download/net/proxy.js';
import {
  createHttpClient,
  followRedirects,
  MAX_REDIRECTS,
} from '../../../public/host/arthas-download/net/http-client.js';

/** 起了的本地服务器（测试结束要关掉） */
const servers: Server[] = [];

/** 连上的 socket（测试结束要关掉） */
const sockets: Socket[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (sockets.length > 0) sockets.pop()?.destroy();
  while (servers.length > 0) servers.pop()?.close();
});

/**
 * 起一个本地 TCP 服务器当作假代理
 * @param reply - 收到 CONNECT 请求后回的话；null 表示不响应
 * @returns 服务器与收到的 CONNECT 请求
 */
const startFakeProxy = async (reply: string | null): Promise<{ server: Server; requests: string[] }> => {
  const requests: string[] = [];
  const server = createServer((socket) => {
    socket.once('data', (chunk) => {
      requests.push(chunk.toString());
      if (reply !== null) socket.write(reply);
      // 回声：隧道通了之后写过去的数据要能原样回来
      socket.on('data', (data) => socket.write(data));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, requests };
};

/**
 * 取本地服务器的端口
 * @param server - 服务器
 * @returns 端口
 */
const portOf = (server: Server): number => {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('服务器没有监听在 TCP 上');
  return address.port;
};

describe('parseProxy', () => {
  it('带协议的地址', () => {
    expect(parseProxy('http://127.0.0.1:7890')).toEqual({ host: '127.0.0.1', port: 7890, authorization: null });
  });

  it('没写协议时按 http 代理处理', () => {
    expect(parseProxy('127.0.0.1:7890')).toEqual({ host: '127.0.0.1', port: 7890, authorization: null });
  });

  it('带账号密码的地址', () => {
    expect(parseProxy('http://user:pw@proxy.local:8080')).toEqual({
      host: 'proxy.local',
      port: 8080,
      authorization: 'Basic dXNlcjpwdw==',
    });
  });

  it('没写端口时按 80', () => {
    expect(parseProxy('http://proxy.local')).toEqual({ host: 'proxy.local', port: 80, authorization: null });
  });

  it('地址为空或不合法时报错', () => {
    expect(() => parseProxy('  ')).toThrow('代理地址为空');
    expect(() => parseProxy('http://主机 名')).toThrow('代理地址不合法');
  });

  it('地址带账号密码又不合法时，报错里不回显地址（错误会经事件与返回值显示到界面上）', () => {
    const creds = 'alice:hunter2';
    const capture = (proxy: string): string => {
      try {
        parseProxy(proxy);
        return '';
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    };
    // 地址本身不合法
    expect(capture(`http://${creds}@主机 名`)).toContain('代理地址不合法');
    expect(capture(`http://${creds}@主机 名`)).not.toContain('hunter2');
    // 端口越界：URL 解析器直接拒绝或放行到端口检查，无论走哪条路，文案都不能带凭据
    const outOfRange = capture(`http://${creds}@proxy.local:99999`);
    expect(outOfRange).toMatch(/代理(地址|端口)不合法/);
    expect(outOfRange).not.toContain('hunter2');
  });
});

describe('openTunnel', () => {
  it('代理回 200 之后隧道是通的：写过去的数据能原样回来', async () => {
    const { server, requests } = await startFakeProxy('HTTP/1.1 200 Connection established\r\n\r\n');
    const socket = await openTunnel(`http://127.0.0.1:${portOf(server)}`, 'arthas.aliyun.com', 443, 1000);
    sockets.push(socket);

    // CONNECT 请求的目标就是目标主机与端口
    expect(requests[0]).toContain('CONNECT arthas.aliyun.com:443');
    expect(requests[0]).toContain('Host: arthas.aliyun.com:443');

    const echoed = await new Promise<string>((resolve) => {
      socket.once('data', (chunk) => resolve(chunk.toString()));
      socket.write('ping');
    });
    expect(echoed).toBe('ping');
  });

  it('代理拒绝 CONNECT 时以说明性错误拒绝', async () => {
    const { server } = await startFakeProxy('HTTP/1.1 403 Forbidden\r\n\r\n');
    await expect(
      openTunnel(`http://127.0.0.1:${portOf(server)}`, 'arthas.aliyun.com', 443, 1000),
    ).rejects.toThrow('代理拒绝建立隧道');
  });

  it('代理地址不合法时直接拒绝', async () => {
    await expect(openTunnel('   ', 'arthas.aliyun.com', 443, 1000)).rejects.toThrow('代理地址为空');
  });

  it('带账号密码的代理会发送 Proxy-Authorization', async () => {
    const { server, requests } = await startFakeProxy('HTTP/1.1 200 Connection established\r\n\r\n');
    const socket = await openTunnel(
      `http://user:pw@127.0.0.1:${portOf(server)}`,
      'arthas.aliyun.com',
      443,
      1000,
    );
    sockets.push(socket);

    expect(requests[0]).toContain('Proxy-Authorization: Basic dXNlcjpwdw==');
  });

  it('代理接受连接但不响应 CONNECT 时按超时失败', async () => {
    const { server } = await startFakeProxy(null);
    await expect(
      openTunnel(`http://127.0.0.1:${portOf(server)}`, 'arthas.aliyun.com', 443, 25),
    ).rejects.toThrow('代理 CONNECT 超过 25ms');
  });
});

describe('followRedirects', () => {
  /** 一次响应的简化形状 */
  const result = (statusCode: number, location: string): {
    statusCode: number;
    location: string;
    contentLength: number;
    content: Buffer;
  } => ({ statusCode, location, contentLength: 0, content: Buffer.alloc(0) });

  it('302 之后继续请求新的地址', async () => {
    const urls: string[] = [];
    const requestOnce = async (url: string) => {
      urls.push(url);
      if (urls.length === 1) return result(302, 'https://maven.aliyun.com/a.zip');
      return result(200, '');
    };
    const response = await followRedirects(requestOnce, 'https://arthas.aliyun.com/download/3.7.3', MAX_REDIRECTS);
    expect(response.statusCode).toBe(200);
    expect(urls).toEqual([
      'https://arthas.aliyun.com/download/3.7.3',
      'https://maven.aliyun.com/a.zip',
    ]);
  });

  it('相对地址的 Location 解析成绝对地址', async () => {
    const urls: string[] = [];
    const requestOnce = async (url: string) => {
      urls.push(url);
      return urls.length === 1 ? result(302, '/a.zip') : result(200, '');
    };
    await followRedirects(requestOnce, 'https://arthas.aliyun.com/download/3.7.3', MAX_REDIRECTS);
    expect(urls[1]).toBe('https://arthas.aliyun.com/a.zip');
  });

  it('重定向次数超过上限时报错', async () => {
    const requestOnce = async () => result(302, 'https://arthas.aliyun.com/next');
    await expect(
      followRedirects(requestOnce, 'https://arthas.aliyun.com/download/3.7.3', 2),
    ).rejects.toThrow('重定向次数超过 2 次');
  });

  it('非重定向的响应直接返回', async () => {
    const requestOnce = async () => result(404, '');
    const response = await followRedirects(requestOnce, 'https://arthas.aliyun.com/x', MAX_REDIRECTS);
    expect(response.statusCode).toBe(404);
  });
});

describe('HTTP 客户端的资源上限', () => {
  /** 造一个只实现本次测试所需方法的假请求 */
  const makeRequest = (): EventEmitter & {
    setTimeout: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  } => {
    const request = new EventEmitter() as EventEmitter & {
      setTimeout: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
    };
    request.setTimeout = vi.fn();
    request.destroy = vi.fn();
    request.end = vi.fn();
    return request;
  };

  it('响应体持续不结束时受总超时限制', async () => {
    const request = makeRequest();
    vi.spyOn(https, 'request').mockImplementation((() => request) as unknown as typeof https.request);
    const client = createHttpClient(20, 1024);

    // 定时器精度：超时触发时算出的毫秒数可能比 20 少一毫秒，只断言「超时了」不断言具体数值
    await expect(client.getFile('https://example.com/arthas.zip', null, () => {})).rejects.toThrow(
      /请求超过 \d+ms/,
    );
  });

  it('响应体超过字节上限时立即失败，不继续累积内存', async () => {
    const request = makeRequest();
    vi.spyOn(https, 'request').mockImplementation(((
      _options: unknown,
      callback: (response: unknown) => void,
    ) => {
      request.end = vi.fn(() => {
        const response = new EventEmitter() as EventEmitter & {
          statusCode: number;
          headers: Record<string, string>;
          destroy: ReturnType<typeof vi.fn>;
        };
        response.statusCode = 200;
        response.headers = {};
        response.destroy = vi.fn();
        callback(response);
        response.emit('data', Buffer.alloc(2048));
      });
      return request;
    }) as unknown as typeof https.request);
    const client = createHttpClient(1000, 1024);

    await expect(client.getFile('https://example.com/arthas.zip', null, () => {})).rejects.toThrow(
      '响应超过大小上限 1024 字节',
    );
    expect(request.destroy).toHaveBeenCalled();
  });
});
