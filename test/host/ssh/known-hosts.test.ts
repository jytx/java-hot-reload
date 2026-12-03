/**
 * @file 主机密钥校验的单测：首次信任并记下指纹、之后不一致就拒绝、指纹文件损坏时拒绝连接
 *
 * ssh2 默认接受任何主机密钥，密码会发给冒充者；known-hosts.js 按 known_hosts 的做法补上这道校验。
 * 不连真实服务器：伪 ssh2 Client 由测试手动调用 connect 配置里的 hostVerifier，模拟握手中的指纹核对。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeServer } from '../../helpers';

/** 伪 ssh2 Client：只记录事件回调与 connect 配置 */
const fakeSsh = vi.hoisted(() => {
  type Handler = (payload?: unknown) => void;
  interface ConnectConfig {
    host: string;
    port: number;
    hostHash?: string;
    hostVerifier?: (fingerprint: string) => boolean;
  }
  interface FakeClient {
    handlers: Record<string, Handler>;
    config: ConnectConfig;
    end: ReturnType<typeof vi.fn>;
  }
  const clients: FakeClient[] = [];
  class ClientStub {
    handlers: Record<string, Handler> = {};
    config: ConnectConfig = { host: '', port: 0 };
    end = vi.fn();
    constructor() {
      clients.push(this);
    }
    on(event: string, handler: Handler): void {
      this.handlers[event] = handler;
    }
    connect(config: ConnectConfig): void {
      this.config = config;
    }
  }
  const { createRequire } = process.getBuiltinModule('node:module') as typeof import('node:module');
  createRequire(import.meta.url)('ssh2').Client = ClientStub;
  return { clients };
});

import { connect, setHostKeyStoreProvider, testConnection } from '../../../public/host/ssh/connection.js';
import {
  createKnownHostsStore,
  judgeHostKey,
  KNOWN_HOSTS_FILE,
  parseKnownHosts,
} from '../../../public/host/ssh/known-hosts.js';

/** 指纹文件的路径 */
const knownHostsPath = (): string => join(dir, KNOWN_HOSTS_FILE);
/** 最近一次新建的伪 Client */
const lastClient = () => fakeSsh.clients[fakeSsh.clients.length - 1];
/**
 * 像 ssh2 在握手里那样核对一次指纹
 * @param fingerprint - 服务器这次出示的主机密钥指纹
 * @returns 是否接受
 */
const verifyHost = (fingerprint: string): boolean => {
  const verifier = lastClient().config.hostVerifier;
  if (verifier === undefined) throw new Error('connect 配置里没有 hostVerifier');
  return verifier(fingerprint);
};
/** 模拟 ssh2 在指纹被拒后的收尾：以 Host denied 报错 */
const denyBySsh2 = (): void => lastClient().handlers.error?.(new Error('Host denied (verification failed)'));

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hr-known-hosts-'));
  setHostKeyStoreProvider(() => createKnownHostsStore(dir));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('judgeHostKey', () => {
  it('没记过的主机放行并要求记下来；记过且一致放行、不重复记', () => {
    expect(judgeHostKey(undefined, 'aaaa', 'h:22')).toEqual({ ok: true, remember: true });
    expect(judgeHostKey('aaaa', 'aaaa', 'h:22')).toEqual({ ok: true, remember: false });
  });

  it('记过但不一致时拒绝，原因里带上记录的与这次的两个指纹和处理办法', () => {
    const judged = judgeHostKey('aaaa', 'bbbb', 'h:22');
    expect(judged.ok).toBe(false);
    if (judged.ok) throw new Error('应当拒绝');
    expect(judged.reason).toContain('h:22');
    expect(judged.reason).toContain('sha256:aaaa');
    expect(judged.reason).toContain('sha256:bbbb');
    expect(judged.reason).toContain('删除指纹文件');
  });
});

describe('指纹文件', () => {
  it('空文件当作没有任何记录', () => {
    expect(parseKnownHosts('', '/x/known-hosts.json')).toEqual({});
  });

  it('内容不是合法的对象时报错：不知道记过什么，就不能当作没记过', () => {
    expect(() => parseKnownHosts('{oops', '/x/known-hosts.json')).toThrow('已知主机指纹文件损坏');
    expect(() => parseKnownHosts('[1,2]', '/x/known-hosts.json')).toThrow('已知主机指纹文件损坏');
  });

  it('首次核对后把指纹写进文件，按「主机:端口」存', () => {
    const store = createKnownHostsStore(dir);
    expect(store.check('10.0.0.1', '22', 'aaaa')).toEqual({ ok: true, reason: null, warning: null });
    expect(JSON.parse(readFileSync(knownHostsPath(), 'utf8'))).toEqual({ '10.0.0.1:22': 'aaaa' });
    expect(store.check('10.0.0.1', '22', 'aaaa')).toEqual({ ok: true, reason: null, warning: null });
  });
});

describe('连接时的主机密钥校验', () => {
  it('connect 配置带 hostHash 与 hostVerifier：ssh2 不再自动接受任何主机密钥', () => {
    void testConnection(makeServer({}), 5000);
    expect(lastClient().config.hostHash).toBe('sha256');
    expect(typeof lastClient().config.hostVerifier).toBe('function');
  });

  it('第一次连某台服务器：指纹被接受并记下来', async () => {
    const pending = testConnection(makeServer({ host: '10.0.0.1' }), 5000);
    expect(verifyHost('aaaa')).toBe(true);
    lastClient().handlers.ready?.();
    await expect(pending).resolves.toEqual({ ok: true });
    expect(JSON.parse(readFileSync(knownHostsPath(), 'utf8'))).toEqual({ '10.0.0.1:22': 'aaaa' });
  });

  it('同一台服务器、指纹没变：照常连上', async () => {
    writeFileSync(knownHostsPath(), JSON.stringify({ '10.0.0.1:22': 'aaaa' }));
    const pending = testConnection(makeServer({ host: '10.0.0.1' }), 5000);
    expect(verifyHost('aaaa')).toBe(true);
    lastClient().handlers.ready?.();
    await expect(pending).resolves.toEqual({ ok: true });
  });

  it('同一台服务器、指纹变了（重装或被冒充）：拒绝连接，说明两个指纹与处理办法', async () => {
    writeFileSync(knownHostsPath(), JSON.stringify({ '10.0.0.1:22': 'aaaa' }));
    const pending = testConnection(makeServer({ host: '10.0.0.1' }), 5000);
    expect(verifyHost('bbbb')).toBe(false);
    denyBySsh2();
    const assertion = expect(pending).rejects.toThrow('主机密钥与上次连接时记录的不一致');
    await assertion;
    // 记录没有被这次冒充的指纹覆盖
    expect(JSON.parse(readFileSync(knownHostsPath(), 'utf8'))).toEqual({ '10.0.0.1:22': 'aaaa' });
  });

  it('拒绝原因里带上两个指纹与指纹文件的路径', async () => {
    writeFileSync(knownHostsPath(), JSON.stringify({ '10.0.0.1:22': 'aaaa' }));
    const pending = testConnection(makeServer({ host: '10.0.0.1' }), 5000);
    verifyHost('bbbb');
    denyBySsh2();
    const error = await pending.then(
      () => null,
      (err: Error) => err.message,
    );
    expect(error).toContain('sha256:aaaa');
    expect(error).toContain('sha256:bbbb');
    expect(error).toContain('删除指纹文件里「10.0.0.1:22」那一项');
    // 要删的文件在哪也说出来，用户不用去找
    expect(error).toContain(knownHostsPath());
  });

  it('指纹文件被改坏时拒绝连接，不当作没记过', async () => {
    writeFileSync(knownHostsPath(), '{oops');
    const pending = testConnection(makeServer({ host: '10.0.0.1' }), 5000);
    expect(verifyHost('aaaa')).toBe(false);
    denyBySsh2();
    await expect(pending).rejects.toThrow('已知主机指纹文件损坏');
  });

  it('同一主机的不同端口各记各的', async () => {
    const first = testConnection(makeServer({ host: '10.0.0.1', port: 22 }), 5000);
    expect(verifyHost('aaaa')).toBe(true);
    lastClient().handlers.ready?.();
    await first;
    // 另一个端口上的服务是另一台机器（或同一个 sshd 的另一把密钥），不能拿 22 端口的记录去比
    const second = testConnection(makeServer({ host: '10.0.0.1', port: 2222 }), 5000);
    expect(verifyHost('bbbb')).toBe(true);
    lastClient().handlers.ready?.();
    await second;
    expect(JSON.parse(readFileSync(knownHostsPath(), 'utf8'))).toEqual({
      '10.0.0.1:22': 'aaaa',
      '10.0.0.1:2222': 'bbbb',
    });
  });

  it('可复用的连接（connect）同样带校验', async () => {
    const pending = connect(makeServer({ host: '10.0.0.1' }), 5000);
    expect(verifyHost('aaaa')).toBe(true);
    lastClient().handlers.ready?.();
    await expect(pending).resolves.toBe(lastClient());
  });
});
