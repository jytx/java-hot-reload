/**
 * @file ssh 模块测试：连接配置构建、exec 通道、测试连接、上传
 *
 * 复制自 ssh-reverse-proxy 的 ssh 模块测试（两个插件各自是独立仓库，无法共享代码），
 * 并按实施约定 §5.1 / §5.4 补了标准输入 EOF、超时、上传与远端断开落定的用例。
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { setHostKeyStoreProvider } from '../../../public/host/ssh/connection.js';
import { createKnownHostsStore } from '../../../public/host/ssh/known-hosts.js';
import {
  execWithClient,
  withTempConnection,
  testConnection,
  shellQuote,
  DEFAULT_EXEC_TIMEOUT_MS,
  DEFAULT_CONNECT_TIMEOUT_MS,
} from '../../../public/host/ssh/exec-channel.js';
import { makeServer } from '../../helpers';
import type { ServerConfig } from '../../../src/types/config';

/**
 * 伪 ssh2 Client：仅记录事件回调，由测试手动触发 ready / error / close，不建立真实连接。
 * preload 侧 CJS 模块经 Node 原生 require 加载，vi.mock 拦截不到其内部的 require('ssh2')；
 * 而 exec-channel.js 在加载时就解构出了 Client，所以必须在它被加载之前替换 ssh2 共享导出上的 Client
 * （写法沿用 ssh-reverse-proxy/test/host-modules.test.ts）。
 */
const fakeSsh = vi.hoisted(() => {
  type Handler = (payload?: unknown) => void;
  interface FakeClient {
    handlers: Record<string, Handler>;
    connect: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    /** 收到的远端命令：验证「开始时发送文本」把命令包进了 su 的 -c 参数 */
    commands: string[];
  }
  const clients: FakeClient[] = [];
  class ClientStub {
    handlers: Record<string, Handler> = {};
    connect = vi.fn();
    end = vi.fn();
    commands: string[] = [];
    constructor() {
      clients.push(this);
    }
    on(event: string, handler: Handler): void {
      this.handlers[event] = handler;
    }
    // 记录收到的命令：包装后这个方法会被换成普通函数，所以用数组记录而不是 spy
    exec(command: string, _callback?: unknown): void {
      this.commands.push(command);
    }
  }
  const { createRequire } = process.getBuiltinModule('node:module') as typeof import('node:module');
  createRequire(import.meta.url)('ssh2').Client = ClientStub;
  return { clients };
});

/** 最近一次新建的伪 Client */
const lastClient = () => fakeSsh.clients[fakeSsh.clients.length - 1];

import { makeHangingStream, makeStream } from './ssh-test-helpers';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/** 加密私钥夹具的路径：用来验「带口令保护但没填口令」这类情况 */
const ENCRYPTED_KEY_PATH = fileURLToPath(
  new URL('../../fixtures/ssh-keys/encrypted_ed25519', TEST_FILE_URL),
);

/** 没有口令保护的私钥夹具的路径 */
const PLAIN_KEY_PATH = fileURLToPath(new URL('../../fixtures/ssh-keys/plain_rsa', TEST_FILE_URL));

// 每次连接都要核对主机指纹，指纹文件默认在真实的插件数据目录下：这里指到一个临时目录，测试不碰真实数据
setHostKeyStoreProvider(() => createKnownHostsStore(mkdtempSync(join(tmpdir(), 'hr-known-hosts-'))));

describe('buildSshConfig（经 connect 传入的配置观察）', () => {
  it('密码认证：带 password，不读私钥；keepalive 60s、就绪超时 20s', () => {
    const config = makeServer({ host: '10.0.0.1', port: 2222, username: 'deploy' });
    void testConnection(config, DEFAULT_CONNECT_TIMEOUT_MS);
    expect(lastClient().connect).toHaveBeenCalledWith({
      host: '10.0.0.1',
      port: 2222,
      username: 'deploy',
      keepaliveInterval: 60000,
      readyTimeout: 20000,
      password: 'secret',
      // 连接带主机密钥校验：指纹按 sha256 交给 hostVerifier（known-hosts.js）
      hostHash: 'sha256',
      hostVerifier: expect.any(Function),
    });
  });

  it('私钥认证：读入私钥文件与口令，不带 password', () => {
    const config: ServerConfig = makeServer({
      authType: 'privateKey',
      password: 'unused',
      // 用真的私钥夹具：buildSshConfig 会先确认私钥能解开，解不开就不发起连接
      privateKeyPath: PLAIN_KEY_PATH,
      passphrase: 'passphrase-1',
    });
    void testConnection(config, DEFAULT_CONNECT_TIMEOUT_MS);
    expect(lastClient().connect).toHaveBeenCalledWith({
      host: config.host,
      port: config.port,
      username: config.username,
      keepaliveInterval: 60000,
      readyTimeout: 20000,
      privateKey: readFileSync(PLAIN_KEY_PATH),
      passphrase: 'passphrase-1',
      hostHash: 'sha256',
      hostVerifier: expect.any(Function),
    });
  });

  it('私钥文件读不到：不发起连接，直接以说明性错误拒绝', async () => {
    const before = fakeSsh.clients.length;
    const config = makeServer({ authType: 'privateKey', privateKeyPath: '/nonexistent/id_rsa' });
    await expect(testConnection(config, DEFAULT_CONNECT_TIMEOUT_MS)).rejects.toThrow('私钥读取失败（/nonexistent/id_rsa）');
    expect(fakeSsh.clients).toHaveLength(before);
  });

  it('私钥带口令保护但没填口令：用中文说明，且不发起连接', async () => {
    const before = fakeSsh.clients.length;
    const config = makeServer({
      authType: 'privateKey',
      privateKeyPath: ENCRYPTED_KEY_PATH,
      passphrase: '',
    });
    // 原来的报错是 ssh2 的英文原话："Cannot parse privateKey: Encrypted private OpenSSH key
    // detected, but no passphrase given" —— 用户既不知道说的是哪个私钥，也不知道该填哪里
    await expect(testConnection(config, DEFAULT_CONNECT_TIMEOUT_MS)).rejects.toThrow('私钥口令');
    await expect(testConnection(config, DEFAULT_CONNECT_TIMEOUT_MS)).rejects.not.toThrow(
      'Cannot parse privateKey',
    );
    expect(fakeSsh.clients).toHaveLength(before);
  });

  it('私钥口令填错：提示口令不对，而不是英文原文', async () => {
    const config = makeServer({
      authType: 'privateKey',
      privateKeyPath: ENCRYPTED_KEY_PATH,
      passphrase: 'wrong-passphrase',
    });
    await expect(testConnection(config, DEFAULT_CONNECT_TIMEOUT_MS)).rejects.toThrow('口令不对');
  });
});

describe('testConnection / withTempConnection', () => {
  it('连接就绪后 resolve { ok: true } 并断开连接', async () => {
    const pending = testConnection(makeServer({}), DEFAULT_CONNECT_TIMEOUT_MS);
    const client = lastClient();
    client.handlers.ready();
    await expect(pending).resolves.toEqual({ ok: true });
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('连接出错时 reject 并断开连接', async () => {
    const pending = testConnection(makeServer({}), DEFAULT_CONNECT_TIMEOUT_MS);
    const client = lastClient();
    client.handlers.error(new Error('connect ECONNREFUSED 192.168.1.101:22'));
    await expect(pending).rejects.toThrow('ECONNREFUSED');
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('远端正常断开（不触发 error）时 promise 也要落定，不能一直挂着', async () => {
    const pending = testConnection(makeServer({}), DEFAULT_CONNECT_TIMEOUT_MS);
    const client = lastClient();
    client.handlers.ready();
    client.handlers.close();
    await expect(pending).rejects.toThrow('连接被远端关闭');
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('超时后 reject 并断开连接', async () => {
    vi.useFakeTimers();
    try {
      const pending = testConnection(makeServer({}), 1000);
      const assertion = expect(pending).rejects.toThrow('超过 1000ms');
      await vi.advanceTimersByTimeAsync(1200);
      await assertion;
      expect(lastClient().end).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('withTempConnection：ready 后用同一个 client 执行操作并断开', async () => {
    const run = vi.fn((_client: unknown) => Promise.resolve('result'));
    const pending = withTempConnection(makeServer({}), run, DEFAULT_CONNECT_TIMEOUT_MS);
    const client = lastClient();
    client.handlers.ready();
    await expect(pending).resolves.toBe('result');
    expect(run).toHaveBeenCalledTimes(1);
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('withTempConnection：操作失败时同样断开并拒绝', async () => {
    const run = vi.fn((_client: unknown) => Promise.reject(new Error('boom')));
    const pending = withTempConnection(makeServer({}), run, DEFAULT_CONNECT_TIMEOUT_MS);
    const client = lastClient();
    client.handlers.ready();
    await expect(pending).rejects.toThrow('boom');
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('漏传超时参数时用兜底值，不报「超过 undefinedms」', async () => {
    vi.useFakeTimers();
    try {
      const pending = withTempConnection(makeServer({}), (async () => 'ok') as never, undefined as never);
      const assertion = expect(pending).rejects.toThrow(`超过 ${DEFAULT_CONNECT_TIMEOUT_MS}ms 没有结束`);
      await vi.advanceTimersByTimeAsync(DEFAULT_CONNECT_TIMEOUT_MS + 100);
      await assertion;
      expect(lastClient().end).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('开始时发送文本（连接层给命令包上身份切换）', () => {
  it('配置了 su 切换时，每条远端命令都被包进 su 的 -c 参数', async () => {
    const run = vi.fn((client: { exec: (command: string, cb: (e: Error | null, s: unknown) => void) => void }) => {
      client.exec('echo hi', () => {});
      return Promise.resolve('done');
    });
    const pending = withTempConnection(
      makeServer({ startText: 'su - appuser' }),
      run,
      DEFAULT_CONNECT_TIMEOUT_MS,
    );
    const client = lastClient();
    client.handlers.ready();
    await expect(pending).resolves.toBe('done');

    // 命令被包成 su - appuser -c '<原命令>'
    expect(client.commands).toEqual([`su - appuser -c ${shellQuote('echo hi')}`]);
  });

  it('没配置时不包装，命令原样发出', async () => {
    const run = vi.fn((client: { exec: (command: string, cb: (e: Error | null, s: unknown) => void) => void }) => {
      client.exec('echo hi', () => {});
      return Promise.resolve('done');
    });
    const pending = withTempConnection(makeServer({}), run, DEFAULT_CONNECT_TIMEOUT_MS);
    const client = lastClient();
    client.handlers.ready();
    await expect(pending).resolves.toBe('done');

    expect(client.commands).toEqual(['echo hi']);
  });
});

describe('execWithClient', () => {
  it('收集 stdout / stderr / 退出码', async () => {
    const { stream, handlers, written } = makeStream();
    const exec = vi.fn((_command: string, callback: (err: Error | null, stream: unknown) => void) => callback(null, stream));
    const pending = execWithClient({ exec } as unknown as Parameters<typeof execWithClient>[0], 'echo hi', 5000);
    expect(exec).toHaveBeenCalledWith('echo hi', expect.any(Function));
    handlers.data(Buffer.from('out'));
    handlers['stderr:data'](Buffer.from('err'));
    handlers.close(0);
    await expect(pending).resolves.toEqual({ stdout: 'out', stderr: 'err', code: 0 });
    // 拿到流后立即发标准输入 EOF：远端命令不该等输入
    expect(written.length).toBe(0);
  });

  it('多字节字符被拆在两块里也不会解成替换符：按字节累积、结束时一次解码', async () => {
    const { stream, handlers } = makeStream();
    const exec = vi.fn((_command: string, callback: (err: Error | null, stream: unknown) => void) => callback(null, stream));
    const pending = execWithClient({ exec } as unknown as Parameters<typeof execWithClient>[0], 'cat A.java', 5000);
    // 「中文」的 UTF-8 是 6 个字节：第一块只给「中」的前 2 个字节，第二块给剩下的 1 个加「文」的 3 个
    const bytes = Buffer.from('中文', 'utf8');
    handlers.data(bytes.subarray(0, 2));
    handlers.data(bytes.subarray(2));
    handlers['stderr:data'](bytes.subarray(0, 1));
    handlers['stderr:data'](bytes.subarray(1));
    handlers.close(0);
    // 逐块 toString() 会得到「��文」：反编译源码里的中文因此出现伪差异
    await expect(pending).resolves.toEqual({ stdout: '中文', stderr: '中文', code: 0 });
  });

  it('超过时限仍未结束时报错', async () => {
    vi.useFakeTimers();
    try {
      const { stream } = makeHangingStream();
      const exec = vi.fn((_command: string, callback: (err: Error | null, stream: unknown) => void) => callback(null, stream));
      const pending = execWithClient({ exec } as unknown as Parameters<typeof execWithClient>[0], 'sleep 999', 1000);
      const assertion = expect(pending).rejects.toThrow('超过 1000ms');
      await vi.advanceTimersByTimeAsync(1200);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('漏传超时参数时用兜底值，不报「超过 undefinedms」', async () => {
    vi.useFakeTimers();
    try {
      const { stream } = makeHangingStream();
      const exec = vi.fn((_command: string, callback: (err: Error | null, stream: unknown) => void) => callback(null, stream));
      // 少传第三个参数：setTimeout(fn, undefined) 会立刻触发，这里必须走兜底值
      const pending = execWithClient({ exec } as unknown as Parameters<typeof execWithClient>[0], 'sleep 999' as never, undefined as never);
      const assertion = expect(pending).rejects.toThrow(`超过 ${DEFAULT_EXEC_TIMEOUT_MS}ms 没有结束`);
      await vi.advanceTimersByTimeAsync(DEFAULT_EXEC_TIMEOUT_MS + 100);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('shellQuote', () => {
  it("单引号被转义成 '\\''，空格与 $ 不会在远端被展开", () => {
    expect(shellQuote('/tmp/hotdeploy/A B')).toBe("'/tmp/hotdeploy/A B'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });
});
